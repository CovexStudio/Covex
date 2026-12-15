#!/bin/bash
# Nightly dump of every Covex database + the SQLite working store.
# Runs as root; postgres access via peer auth (no password on disk).
#
# THIS IS THE LIVE SCRIPT, retrieved from /usr/local/sbin/covex-backup.sh on 2026-07-30 and
# committed so it stops existing on exactly one disk. Everything up to the retention line is the
# behaviour that has been running nightly since 2026-07-22; the additions are marked.
#
# Install with:  install -m 700 deploy/server/covex-backup.sh /usr/local/sbin/covex-backup.sh
set -uo pipefail
DEST=${BACKUP_ROOT:-/var/backups/covex}
STAMP=$(date -u +%Y%m%dT%H%M%SZ)
RETAIN_DAYS=14
STATUS="$DEST/last-backup.txt"
MIN_FREE_MB=${COVEX_BACKUP_MIN_FREE_MB:-5000}
LOCK_FILE=${COVEX_BACKUP_LOCK_FILE:-/var/lock/covex-backup.lock}

mkdir -p "$DEST"

# ADDED 2026-07-30: pessimistic status file. Written FAIL first, so a SIGKILL, an OOM or a power
# loss cannot leave a stale PASS behind - the file's mere existence is never evidence of success.
# It is also the only thing the off-box verifier can read: before this, these scripts reported
# only to the journal, so nothing outside the box could tell a good night from a silent failure.
printf 'FAIL %s run started but did not complete\n' "$(date -u +%FT%TZ)" > "$STATUS"

# ADDED 2026-07-30: a lock, so a slow run and the next timer firing cannot interleave.
exec 9>"$LOCK_FILE"
flock -n 9 || { printf 'FAIL %s another run holds the lock\n' "$(date -u +%FT%TZ)" > "$STATUS"; exit 1; }

# ADDED 2026-07-30: refuse to start below a free-space floor. This converts "the disk filled and
# backups quietly stopped" into a loud failure BEFORE the disk is full.
free_mb=$(df -Pm "$DEST" | awk 'NR==2{print $4}')
if [ "${free_mb:-0}" -lt "$MIN_FREE_MB" ]; then
  printf 'FAIL %s only %sMB free under %s (need %sMB)\n' "$(date -u +%FT%TZ)" "$free_mb" "$DEST" "$MIN_FREE_MB" > "$STATUS"
  echo "BACKUP REFUSED: only ${free_mb}MB free" >&2; exit 1
fi

rc=0
app_ready=1
snapshot_open=0
snapshot_pid=""
app_out="$DEST/covex_app_${STAMP}.dump"
app_tmp="${app_out}.partial"
uis_out="$DEST/covex_app_${STAMP}.uis.csv"
uis_tmp="${uis_out}.partial"
uis_count_out="$DEST/covex_app_${STAMP}.uis.count"
uis_count_tmp="${uis_count_out}.partial"
uis_hash_out="$DEST/covex_app_${STAMP}.uis.sha256"
uis_hash_tmp="${uis_hash_out}.partial"
rows_out="$DEST/covex_app_${STAMP}.rows"
rows_tmp="${rows_out}.partial"
wallets_out="$DEST/covex_wallets_${STAMP}.dump"
wallets_tmp="${wallets_out}.partial"
history_out="$DEST/covex_history_${STAMP}.dump"
history_tmp="${history_out}.partial"
backup_out="$DEST/covex_backup_${STAMP}.dump"
backup_tmp="${backup_out}.partial"
generation_committed=0
close_snapshot() {
  if [ "$snapshot_open" -eq 1 ]; then
    printf 'ROLLBACK;\n\\q\n' >&"${APP_SNAPSHOT[1]}" 2>/dev/null || true
    wait "$snapshot_pid" 2>/dev/null || true
    snapshot_open=0
  fi
  if [ "$generation_committed" -ne 1 ]; then
    rm -f -- "$app_tmp" "$uis_tmp" "$uis_count_tmp" "$uis_hash_tmp" "$rows_tmp" \
      "$wallets_tmp" "$history_tmp" "$backup_tmp" \
      "$app_out" "$uis_out" "$uis_count_out" "$uis_hash_out" "$rows_out" \
      "$wallets_out" "$history_out" "$backup_out"
  fi
}
trap close_snapshot EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

# Export ONE repeatable-read snapshot and keep its transaction open until both the covex_app dump
# and the non-regenerable Studio companion have consumed it. Previously pg_dump and psql opened
# independent snapshots, so a publish between them could create a generation that did not restore
# coherently. A backup with no shared snapshot is now a failed backup, never a best-effort one.
coproc APP_SNAPSHOT { sudo -u postgres psql -X -qAt -v ON_ERROR_STOP=1 covex_app; }
snapshot_pid=$APP_SNAPSHOT_PID
snapshot_open=1
if ! printf 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;\nSELECT pg_export_snapshot();\n' >&"${APP_SNAPSHOT[1]}" \
   || ! IFS= read -r app_snapshot <&"${APP_SNAPSHOT[0]}"; then
  echo "BACKUP FAILED: could not export the covex_app snapshot" >&2
  exit 1
fi
case "$app_snapshot" in
  ''|*[!0-9A-Fa-f-]*) echo "BACKUP FAILED: PostgreSQL returned an invalid snapshot id" >&2; exit 1 ;;
esac

snapshot_scalar() {
  local query=$1
  printf "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;\nSET TRANSACTION SNAPSHOT '%s';\n%s;\nCOMMIT;\n" \
    "$app_snapshot" "$query" \
    | sudo -u postgres psql -X -qAt -v ON_ERROR_STOP=1 covex_app 2>/dev/null
}

rows_before=$(snapshot_scalar "SELECT count(*) FROM app.covenants") || {
  echo "BACKUP FAILED: could not count app.covenants in the exported snapshot" >&2; exit 1;
}

# covex_app is written first and must use the exported snapshot. Write into a partial file and
# rename only after pg_dump succeeds, so a killed run cannot look like a complete generation.
rm -f "$app_tmp"
if sudo -u postgres pg_dump --format=custom --snapshot="$app_snapshot" \
   --exclude-table-data='app.generated_uis' --file="$app_tmp" covex_app; then
  if ! chmod 600 "$app_tmp"; then
    echo "BACKUP FAILED: could not protect the staged covex_app dump" >&2
    rc=1; app_ready=0
  fi
else
  echo "BACKUP FAILED: covex_app" >&2; rm -f "$app_tmp"; rc=1; app_ready=0
fi

# The other databases have independent transaction domains. They still publish atomically, but
# they do not pretend to share a PostgreSQL snapshot with covex_app.
for db in covex_wallets covex_history covex_backup; do
  out="$DEST/${db}_${STAMP}.dump"
  tmp="${out}.partial"
  rm -f "$tmp"
  if sudo -u postgres pg_dump --format=custom --file="$tmp" "$db"; then
    # Keep every auxiliary database staged until the app generation is ready. The covex_app dump
    # is the public commit marker, so publishing it while one of these is absent would let encrypt
    # and offsite report a complete generation that cannot restore the whole service.
    chmod 600 "$tmp" || { echo "BACKUP FAILED: could not protect staged $db dump" >&2; rc=1; }
  else
    echo "BACKUP FAILED: $db" >&2; rm -f "$tmp"; rc=1
  fi
done

# The companion to that exclusion. Preserve every non-regenerable row with every data and
# integrity column. In particular, ui_html can contain a creator-authored Code page and cannot
# be reconstructed from ui_config. revision and content_digest are the signed publish history.
# The exact row count comes from PostgreSQL, not wc: valid CSV fields can contain newlines.
uis_sql="SELECT covenant_id, owner_address, tier, ui_html, ui_config, slug, is_published, featured, ui_generated_at, created_at, revision, content_digest
         FROM app.generated_uis
         WHERE tier IN ('TERMINAL', 'TRUSTED', 'METADATA')
         ORDER BY covenant_id, slug"
uis_count_sql="SELECT count(*) FROM app.generated_uis WHERE tier IN ('TERMINAL', 'TRUSTED', 'METADATA')"
uis_rows_before=$(snapshot_scalar "$uis_count_sql") || {
  echo "BACKUP FAILED: could not count generated_uis in the exported snapshot" >&2; rc=1; app_ready=0;
}
rm -f "$uis_tmp"
if {
  printf "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;\nSET TRANSACTION SNAPSHOT '%s';\n" "$app_snapshot"
  printf 'COPY (%s) TO STDOUT WITH (FORMAT CSV, HEADER TRUE);\nCOMMIT;\n' "$uis_sql"
} | sudo -u postgres psql -X -q -v ON_ERROR_STOP=1 covex_app > "$uis_tmp" 2>/dev/null \
  && [ -s "$uis_tmp" ] && chmod 600 "$uis_tmp"; then
  uis_rows_after=$uis_rows_before
  case "$uis_rows_before:$uis_rows_after" in
    *[!0-9:]*|:*|*:) echo "BACKUP FAILED: could not bracket generated_uis companion rows" >&2; rc=1; app_ready=0 ;;
    *)
      rm -f "$uis_count_tmp" "$uis_hash_tmp"
      if printf '%s %s\n' "$uis_rows_before" "$uis_rows_after" > "$uis_count_tmp" \
        && sha256sum "$uis_tmp" | awk '{print $1}' > "$uis_hash_tmp" \
        && [ -s "$uis_count_tmp" ] && [ -s "$uis_hash_tmp" ] \
        && chmod 600 "$uis_tmp" "$uis_count_tmp" "$uis_hash_tmp"; then
        :
      else
        echo "BACKUP FAILED: could not write or protect generated_uis sidecars" >&2
        rc=1; app_ready=0
      fi ;;
  esac
else
  rm -f "$uis_tmp"
  echo "BACKUP FAILED: could not write the generated_uis companion ($uis_out)" >&2; rc=1; app_ready=0
fi

# Every covex_app artifact above now refers to the same immutable database view. Only now may the
# exporting transaction close and release its snapshot.
if ! printf 'COMMIT;\n\\q\n' >&"${APP_SNAPSHOT[1]}" || ! wait "$snapshot_pid"; then
  echo "BACKUP FAILED: snapshot holder did not close cleanly" >&2
  rc=1; app_ready=0
fi
snapshot_open=0
rows_after=$rows_before

# Record the covenant row count from the SAME exported snapshot as the dump. Older generations
# needed a before/after bracket because they sampled the live table outside pg_dump's snapshot;
# new generations intentionally write the same exact number twice so the existing restore format
# remains backward compatible while the assertion becomes exact.
if [ -s "$app_tmp" ]; then
  if [ -n "$rows_before" ] && [ -n "$rows_after" ] \
     && [ "$rows_before" -gt 0 ] 2>/dev/null && [ "$rows_after" -gt 0 ] 2>/dev/null; then
    rm -f "$rows_tmp"
    if printf '%s %s\n' "$rows_before" "$rows_after" > "$rows_tmp" \
       && [ -s "$rows_tmp" ] && chmod 600 "$rows_tmp"; then
      :
    else
      rm -f "$rows_tmp"
      echo "BACKUP FAILED: could not atomically write the app.covenants count sidecar" >&2
      rc=1; app_ready=0
    fi
  else
    echo "BACKUP FAILED: could not record the app.covenants row-count bracket" >&2; rc=1; app_ready=0
  fi
fi

# Commit the generation with the dump LAST. Every reader selects generations by
# covex_app_<stamp>.dump, so that filename is the commit marker: it cannot become visible until
# all four required companions are durable. The EXIT trap removes both staged and accidentally
# exposed files if any rename or signal interrupts this sequence.
if [ "$rc" -eq 0 ] && [ "$app_ready" -eq 1 ] \
   && [ -s "$app_tmp" ] && [ -s "$uis_tmp" ] && [ -s "$uis_count_tmp" ] \
   && [ -s "$uis_hash_tmp" ] && [ -s "$rows_tmp" ] \
   && [ -s "$wallets_tmp" ] && [ -s "$history_tmp" ] && [ -s "$backup_tmp" ]; then
  if mv -f "$wallets_tmp" "$wallets_out" \
     && mv -f "$history_tmp" "$history_out" \
     && mv -f "$backup_tmp" "$backup_out" \
     && mv -f "$uis_tmp" "$uis_out" \
     && mv -f "$uis_count_tmp" "$uis_count_out" \
     && mv -f "$uis_hash_tmp" "$uis_hash_out" \
     && mv -f "$rows_tmp" "$rows_out" \
     && mv -f "$app_tmp" "$app_out"; then
    generation_committed=1
  else
    echo "BACKUP FAILED: could not atomically commit the complete database generation" >&2
    rc=1; app_ready=0
  fi
else
  echo "BACKUP FAILED: database generation is incomplete and was not published" >&2
  rc=1; app_ready=0
fi
# SQLite working store - RETIRED 2026-08-05, no longer copied.
#
# The 2026-07-30 note here said this was an owner decision rather than a maintenance one, and left
# the nightly copy running. It is now an evidenced decision. Measured on the box:
#
#   * the file has not been written since 2026-07-24 05:59, while the backend has restarted many
#     times since (it connects to Postgres; `lsof` shows no process holding the file open)
#   * EVERY table in it is superseded by Postgres, checked row-for-row:
#         covenants      9,581 -> 38,140      generated_uis 16,179 -> 41,137
#         visibilities  16,179 -> 41,137      events         5,000 ->  5,000
#         payments/accounts/crawler_state  1 ->      1
#     the only table Postgres does not have, custom_ui_configs, is EMPTY in SQLite
#   * the copies were 5.3 GB of a 5.6 GB backup directory - 95% of the space, protecting nothing
#
# The FILE is deliberately left in place on the box; deleting live data is the owner's call, and
# the historical archives already written are untouched. What stops is spending 191 MB a night on
# a store nothing reads. Set COVEX_BACKUP_SQLITE=1 to resume copying it (e.g. before a one-off
# forensic comparison).
if [ "${COVEX_BACKUP_SQLITE:-0}" = "1" ] && [ -f /srv/covex/data/covex.db ]; then
  if command -v sqlite3 >/dev/null 2>&1; then
    sqlite3 /srv/covex/data/covex.db ".backup '$DEST/covex_sqlite_${STAMP}.db'" || { echo "BACKUP FAILED: sqlite" >&2; rc=1; }
  else
    cp /srv/covex/data/covex.db "$DEST/covex_sqlite_${STAMP}.db" || rc=1
  fi
  chmod 600 "$DEST/covex_sqlite_${STAMP}.db" 2>/dev/null || true
  echo "sqlite copy taken (COVEX_BACKUP_SQLITE=1)"
fi
find "$DEST" -type f -mtime +$RETAIN_DAYS -delete

# ADDED 2026-07-30: assert the dump from this exact run is actually there and non-trivial. Looking
# up the directory's newest file could accidentally grade an older generation after a clock jump
# or a touched archive. A pg_dump that exits 0 having written a 0-byte file is not a backup, and
# `rc` alone would not catch it.
newest_app=$app_out
if [ ! -s "$newest_app" ]; then
  printf 'FAIL %s no covex_app dump was produced\n' "$(date -u +%FT%TZ)" > "$STATUS"
  echo "BACKUP FAILED: no covex_app dump" >&2; exit 1
fi
app_bytes=$(stat -c%s "$newest_app")
if [ "$app_bytes" -lt 1000000 ]; then
  printf 'FAIL %s covex_app dump is only %s bytes\n' "$(date -u +%FT%TZ)" "$app_bytes" > "$STATUS"
  echo "BACKUP FAILED: covex_app dump suspiciously small (${app_bytes} bytes)" >&2; exit 1
fi

echo "backup complete ${STAMP} rc=$rc"
if [ "$rc" -eq 0 ]; then
  printf 'PASS %s %s %s bytes\n' "$(date -u +%FT%TZ)" "$(basename "$newest_app")" "$app_bytes" > "$STATUS"
else
  printf 'FAIL %s at least one database failed to dump\n' "$(date -u +%FT%TZ)" > "$STATUS"
fi
exit $rc
