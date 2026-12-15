#!/bin/bash
# Restore drill: a backup you have never restored is a hope, not a backup.
# Restores the newest dump of each DB into a scratch database, asserts it opens and its contents
# match the source, then drops the scratch DB.
#
# THIS IS THE LIVE SCRIPT, retrieved from /usr/local/sbin/covex-restore-drill.sh on 2026-07-30 and
# committed so it stops existing on exactly one disk.
#
# WHY IT CHANGED. As retrieved, the only content assertion was a source-vs-restored count of tables
# in public+app. Three of the four databases (covex_wallets, covex_history, covex_backup) are empty,
# so for those the comparison is 0 = 0 - true by construction, unreachable as a failure, and it
# printed "OK (restored, 0 public tables match source)" every week while proving nothing. A gate
# that cannot fail is worse than no gate, because it is trusted.
#
# What it asserts now:
#   * pg_restore must succeed          (unchanged - this part was always real)
#   * a database with tables must match on table count           -> counted as VERIFIED
#   * a database with NO tables is reported as SKIPPED, not OK   -> never counted as verified
#   * at least one database must be verified                     -> zero verified is a FAILURE
#   * covex_app's covenant ROWS must come back, and be non-zero  -> the real payload check
#   * continuity: every one of the last 6 days must have a covex_app dump, so a week of failures
#     cannot hide behind one good Saturday night
#
# Install with:  install -m 700 deploy/server/covex-restore-drill.sh /usr/local/sbin/covex-restore-drill.sh
set -uo pipefail
DEST=${BACKUP_ROOT:-/var/backups/covex}
STATUS="$DEST/last-restore-drill.txt"
UIS_COMPANION_CUTOFF=20260904T000000Z
rc=0
verified=0
app_scratch=""

mkdir -p "$DEST"
printf 'FAIL %s drill started but did not complete\n' "$(date -u +%FT%TZ)" > "$STATUS"

# Restore one complete generation. Choosing the newest file independently for every database can
# mix different backup runs and can select an auxiliary dump from a failed run whose app marker was
# never published. covex_app is committed last, so its timestamp names the only generation this
# drill may claim to verify.
generation_app=$(find "$DEST" -maxdepth 1 -type f -name 'covex_app_*.dump' -print 2>/dev/null \
  | sort | tail -1)
if [ -z "$generation_app" ]; then
  echo "DRILL FAIL: no dump for covex_app" >&2
  printf 'FAIL %s no complete covex_app generation\n' "$(date -u +%FT%TZ)" > "$STATUS"
  exit 1
fi
generation_name=$(basename "$generation_app")
generation_stamp=${generation_name#covex_app_}
generation_stamp=${generation_stamp%.dump}
case "$generation_stamp" in
  [0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]T[0-9][0-9][0-9][0-9][0-9][0-9]Z) : ;;
  *) echo "DRILL FAIL: unreadable generation timestamp in $generation_name" >&2; exit 1 ;;
esac

for db in covex_app covex_wallets covex_history covex_backup; do
  newest="$DEST/${db}_${generation_stamp}.dump"
  if [ ! -s "$newest" ]; then echo "DRILL FAIL: generation $generation_stamp has no non-empty dump for $db" >&2; rc=1; continue; fi
  scratch="drill_${db}"
  sudo -u postgres dropdb --if-exists "$scratch" >/dev/null 2>&1
  sudo -u postgres createdb "$scratch" >/dev/null 2>&1
  if ! sudo -u postgres pg_restore --dbname="$scratch" --no-owner --no-privileges "$newest" >/dev/null 2>&1; then
    echo "DRILL FAIL: pg_restore errored for $db ($newest)" >&2; rc=1
  fi
  counts_ok=1
  if ! src=$(sudo -u postgres psql -v ON_ERROR_STOP=1 -tAd "$db" \
      -c "select count(*) from information_schema.tables where table_schema in ('public','app')" 2>/dev/null); then
    echo "DRILL FAIL: could not count source tables for $db" >&2
    rc=1; counts_ok=0; src=""
  fi
  if ! dst=$(sudo -u postgres psql -v ON_ERROR_STOP=1 -tAd "$scratch" \
      -c "select count(*) from information_schema.tables where table_schema in ('public','app')" 2>/dev/null); then
    echo "DRILL FAIL: could not count restored tables for $db" >&2
    rc=1; counts_ok=0; dst=""
  fi
  case "$src:$dst" in
    *[!0-9:]*|:*|*:)
      if [ "$counts_ok" -eq 1 ]; then
        echo "DRILL FAIL: unreadable table count for $db (source=${src:-?}, restored=${dst:-?})" >&2
        rc=1; counts_ok=0
      fi ;;
  esac

  if [ "$counts_ok" -ne 1 ]; then
    : # Query failure is a hard drill failure. It must never be relabelled as an empty-source skip.
  elif [ "$src" -eq 0 ] && [ "$dst" -eq 0 ]; then
    # Both sides are empty, so "src = dst" is unreachable as a failure. Say SKIPPED out loud.
    echo "  $db: SKIPPED (source has 0 tables in public+app - a count match here proves nothing)"
  elif [ "$src" -eq 0 ]; then
    echo "DRILL FAIL: $db source has 0 tables but restored copy has $dst" >&2; rc=1
  elif [ "$src" = "$dst" ]; then
    echo "  $db: OK (restored, $dst tables match source)"
    verified=$((verified + 1))
  else
    echo "DRILL FAIL: $db table count source=$src restored=$dst" >&2; rc=1
  fi

  # The payload check: for covex_app, tables matching is not enough - the ROWS must come back.
  #
  # Compare against the count recorded WHEN THE DUMP WAS TAKEN (the .rows sidecar written by
  # covex-backup.sh), never against the live table. app.covenants grows all day as the crawler
  # indexes, so a live comparison is guaranteed to fail - measured on 2026-07-30, live 29534 against
  # a four-hour-old dump's 29410. A gate that can never pass gets switched off, exactly like one
  # that can never fail.
  if [ "$db" = "covex_app" ]; then
    drow=$(sudo -u postgres psql -tAd "$scratch" -c "select count(*) from app.covenants" 2>/dev/null)
    sidecar="${newest%.dump}.rows"
    case "${drow:-x}" in
      ''|*[!0-9]*)
        echo "DRILL FAIL: could not count app.covenants in the restored copy" >&2; rc=1 ;;
      *)
        if [ "$drow" -eq 0 ]; then
          echo "DRILL FAIL: app.covenants restored EMPTY - the dump carries no covenant rows" >&2; rc=1
        elif [ -s "$sidecar" ]; then
          # Sidecar formats: "N" (pre-2026-08-11: one count, taken AFTER the dump finished) or
          # "N M" (bracket: count before the dumps started, count after they finished). pg_dump
          # snapshots at START, so the single-number format overshoots by every row the crawler
          # indexed during the dump window (measured 2026-08-09: restored=86766, sidecar=86767).
          # The bracket keeps the assertion race-free and still exact on a quiet night (N = M).
          lo=$(awk '{print $1}' "$sidecar" | tr -dc '0-9')
          hi=$(awk '{print $NF}' "$sidecar" | tr -dc '0-9')
          [ -z "$hi" ] && hi=$lo
          if [ -n "$lo" ] && [ "$drow" -ge "$lo" ] 2>/dev/null && [ "$drow" -le "$hi" ] 2>/dev/null; then
            if [ "$lo" = "$hi" ]; then
              echo "  covex_app: $drow covenant rows restored, exactly matching the count recorded at dump time"
            else
              echo "  covex_app: $drow covenant rows restored, inside the dump-window bracket $lo..$hi recorded at dump time"
            fi
          else
            echo "DRILL FAIL: app.covenants restored=$drow outside the dump-time bracket ${lo:-?}..${hi:-?}" >&2; rc=1
          fi
        else
          # Pre-sidecar dumps (taken before 2026-07-30) cannot be checked exactly. Assert a floor
          # against the live table so a truncated restore is still caught, and say plainly that
          # this is the weaker check rather than letting it read like an exact match.
          live=$(sudo -u postgres psql -tAd "$db" -c "select count(*) from app.covenants" 2>/dev/null)
          floor=$(( ${live:-0} * 90 / 100 ))
          if [ "$floor" -gt 0 ] && [ "$drow" -ge "$floor" ]; then
            echo "  covex_app: $drow covenant rows restored (no .rows sidecar on this pre-2026-07-30 dump, so checked against a 90% floor of the live ${live} - WEAKER than an exact match)"
          else
            echo "DRILL FAIL: app.covenants restored=$drow is below 90% of the live count ${live:-?}" >&2; rc=1
          fi
        fi ;;
    esac
  fi
  if [ "$db" = "covex_app" ]; then
    app_scratch="$scratch"
  else
    sudo -u postgres dropdb --if-exists "$scratch" >/dev/null 2>&1
  fi
done

# A drill where every database was skipped has proven nothing. Refuse to call that a pass.
if [ "$verified" -eq 0 ]; then
  echo "DRILL FAIL: no database was verified - every comparison was skipped, so this run proved nothing" >&2
  rc=1
fi

# The generated_uis companion. covex-backup.sh excludes that table's DATA from the covex_app dump
# (it was 70% of the archive and is regenerated by the crawler) and writes the rows that are NOT
# auto-generated blobs beside it. That trade is only safe if something checks the companion is
# really there and really holds what the backup said it held - otherwise the exclusion is a silent
# way to stop backing up the one row that cannot be rebuilt.
companion_generations=0
for app_dump in "$DEST"/covex_app_*.dump; do
  [ -e "$app_dump" ] || continue
  app_name=$(basename "$app_dump")
  app_stamp=${app_name#covex_app_}
  app_stamp=${app_stamp%.dump}
  case "$app_stamp" in
    [0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]T[0-9][0-9][0-9][0-9][0-9][0-9]Z) : ;;
    *) echo "DRILL FAIL: cannot grade Studio companions for timestamp-less dump $app_name" >&2; rc=1; continue ;;
  esac
  [[ "$app_stamp" < "$UIS_COMPANION_CUTOFF" ]] && continue
  companion_generations=$((companion_generations + 1))
  prefix="${app_dump%.dump}"
  generation_ok=1
  for companion in "$prefix.rows" "$prefix.uis.csv" "$prefix.uis.count" "$prefix.uis.sha256"; do
    if [ ! -s "$companion" ]; then
      echo "DRILL FAIL: current generation $app_stamp is missing non-empty $(basename "$companion")" >&2
      rc=1; generation_ok=0
    fi
  done
  [ "$generation_ok" -eq 1 ] || continue

  for bracket in "$prefix.rows" "$prefix.uis.count"; do
    lo=$(awk '{print $1}' "$bracket")
    hi=$(awk '{print $NF}' "$bracket")
    case "$lo:$hi" in
      *[!0-9:]*|:*|*:)
        echo "DRILL FAIL: $(basename "$bracket") carries no readable non-empty count bracket" >&2
        rc=1; generation_ok=0 ;;
    esac
  done
  expected_hash=$(tr -d '\r\n' < "$prefix.uis.sha256")
  case "$expected_hash" in
    ''|*[!0-9a-f]* )
      echo "DRILL FAIL: $(basename "$prefix.uis.sha256") is not a lowercase SHA-256 digest" >&2
      rc=1; generation_ok=0 ;;
  esac
  [ "${#expected_hash}" -eq 64 ] || {
    echo "DRILL FAIL: $(basename "$prefix.uis.sha256") is not a 64-character SHA-256 digest" >&2
    rc=1; generation_ok=0
  }
  if [ "$generation_ok" -eq 1 ]; then
    actual_hash=$(sha256sum "$prefix.uis.csv" | awk '{print $1}')
    if [ "$actual_hash" != "$expected_hash" ]; then
      echo "DRILL FAIL: Studio companion hash mismatch for generation $app_stamp" >&2
      rc=1
    else
      echo "  Studio companion generation $app_stamp: complete and exact hash verified"
    fi
  fi
done

newest_app=$generation_app
if [ -z "$newest_app" ]; then
  : # the per-database loop above has already failed for a missing covex_app dump
else
  uis_csv="${newest_app%.dump}.uis.csv"
  uis_count="${newest_app%.dump}.uis.count"
  uis_hash="${newest_app%.dump}.uis.sha256"
  if [ ! -f "$uis_csv" ]; then
    app_name=$(basename "$newest_app")
    app_stamp=${app_name#covex_app_}
    app_stamp=${app_stamp%.dump}
    case "$app_stamp" in
      [0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]T[0-9][0-9][0-9][0-9][0-9][0-9]Z)
        if [[ "$app_stamp" < "$UIS_COMPANION_CUTOFF" ]]; then
          # Pre-cutover dumps carry generated_uis data inside the dump itself.
          echo "  generated_uis companion: legacy in-dump generation $(basename "$newest_app")"
        else
          echo "DRILL FAIL: current dump $(basename "$newest_app") has no generated_uis companion" >&2
          rc=1
        fi ;;
      *)
        echo "DRILL FAIL: cannot grade generated_uis companion for timestamp-less dump $(basename "$newest_app")" >&2
        rc=1 ;;
    esac
  elif [ ! -s "$uis_csv" ]; then
    echo "DRILL FAIL: the generated_uis companion $(basename "$uis_csv") is empty - not even a header row" >&2; rc=1
  else
    want=$(cat "$uis_count" 2>/dev/null)
    lo=$(printf '%s\n' "$want" | awk '{print $1}')
    hi=$(printf '%s\n' "$want" | awk '{print $NF}')
    [ -z "$hi" ] && hi=$lo
    case "$lo:$hi" in
      *[!0-9:]*|:*|*:)
        echo "DRILL FAIL: no readable row count beside $(basename "$uis_csv"), so the companion cannot be graded" >&2; rc=1 ;;
      *)
        columns="covenant_id, owner_address, tier, ui_html, ui_config, slug, is_published, featured, ui_generated_at, created_at, revision, content_digest"
        if [ -z "$app_scratch" ]; then
          echo "DRILL FAIL: no restored covex_app database is available for generated_uis import" >&2; rc=1
        elif ! cat "$uis_csv" | sudo -u postgres psql -v ON_ERROR_STOP=1 -d "$app_scratch" \
          -c "\\copy app.generated_uis ($columns) FROM STDIN WITH (FORMAT csv, HEADER true)" >/dev/null 2>&1; then
          echo "DRILL FAIL: generated_uis companion could not be imported into the restored database" >&2; rc=1
        else
          have=$(sudo -u postgres psql -tAd "$app_scratch" -c "SELECT count(*) FROM app.generated_uis" 2>/dev/null)
          if [ -z "$lo" ] || [ "$have" -lt "$lo" ] 2>/dev/null || [ "$have" -gt "$hi" ] 2>/dev/null; then
            echo "DRILL FAIL: generated_uis restored=$have outside backup bracket ${lo:-?}..${hi:-?}" >&2; rc=1
          elif [ ! -s "$uis_hash" ]; then
            echo "DRILL FAIL: no content hash beside $(basename "$uis_csv"), so restored Studio bytes cannot be graded" >&2; rc=1
          else
            restored_csv=$(mktemp)
            # Re-export with the same PostgreSQL COPY serializer used by covex-backup.sh. psql's
            # --csv display mode can render the same values with different quoting, so hashing
            # that presentation produces a false corruption alarm even after an exact import.
            restored_sql="COPY (SELECT $columns FROM app.generated_uis ORDER BY covenant_id, slug) TO STDOUT WITH (FORMAT CSV, HEADER TRUE)"
            if ! sudo -u postgres psql -X -q -v ON_ERROR_STOP=1 -d "$app_scratch" \
              -c "$restored_sql" > "$restored_csv" 2>/dev/null; then
              echo "DRILL FAIL: could not export restored generated_uis rows for comparison" >&2; rc=1
            else
              expected_hash=$(tr -dc '0-9a-f' < "$uis_hash")
              restored_hash=$(sha256sum "$restored_csv" | awk '{print $1}')
              if [ "$restored_hash" = "$expected_hash" ]; then
                echo "  generated_uis companion: $have row(s) imported with exact HTML, config, revision and digest"
              else
                echo "DRILL FAIL: restored generated_uis bytes differ from the backup companion" >&2; rc=1
              fi
            fi
            rm -f "$restored_csv"
          fi
        fi ;;
    esac
  fi
fi

if [ -n "$app_scratch" ]; then
  sudo -u postgres dropdb --if-exists "$app_scratch" >/dev/null 2>&1
fi

# Continuity: freshness alone is satisfied by one good night in a week of failures.
missing_days=""
for d in 1 2 3 4 5 6; do
  day=$(date -u -d "-${d} day" +%Y%m%d)
  ls "$DEST"/covex_app_"${day}"T*.dump >/dev/null 2>&1 || missing_days="${missing_days} ${day}"
done
if [ -n "$missing_days" ]; then
  echo "DRILL FAIL: no covex_app dump for day(s):${missing_days}" >&2; rc=1
else
  echo "  continuity: a covex_app dump exists for each of the last 6 days"
fi

if [ $rc -eq 0 ]; then
  echo "RESTORE DRILL: PASS"
  printf 'PASS %s verified=%s databases, Studio_generations=%s, covenant rows matched, 6-day continuity OK\n' \
    "$(date -u +%FT%TZ)" "$verified" "$companion_generations" > "$STATUS"
else
  echo "RESTORE DRILL: FAIL"
  printf 'FAIL %s see journalctl -u covex-restore-drill\n' "$(date -u +%FT%TZ)" > "$STATUS"
fi
exit $rc
