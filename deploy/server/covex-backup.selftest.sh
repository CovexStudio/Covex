#!/bin/bash
# Deterministic backup transaction test. No database or live backup directory is touched.
set -euo pipefail

HERE=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
SCRIPT="$HERE/covex-backup.sh"
TMP=$(mktemp -d)
trap 'rm -rf -- "$TMP"' EXIT
mkdir -p "$TMP/bin" "$TMP/backups"
export MOCK_LOG="$TMP/pg_dump.log"
export MOCK_PSQL_LOG="$TMP/psql.log"

cat > "$TMP/bin/sudo" <<'SH'
#!/bin/bash
set -e
if [ "${1:-}" = "-u" ]; then shift 2; fi
exec "$@"
SH

cat > "$TMP/bin/psql" <<'SH'
#!/bin/bash
set -e
while IFS= read -r line; do
  printf '%s %s\n' "$$" "$line" >> "$MOCK_PSQL_LOG"
  case "$line" in
    *pg_export_snapshot*)
      [ "${MOCK_FAIL_SNAPSHOT:-0}" != "1" ] || exit 2
      printf '%s\n' '00000003-0000001B-1'
      ;;
    *"SELECT count(*) FROM app.covenants"*) printf '%s\n' '2' ;;
    *"SELECT count(*) FROM app.generated_uis"*) printf '%s\n' '1' ;;
    "COPY ("*)
      [ "${MOCK_FAIL_COPY:-0}" != "1" ] || exit 3
      printf '%s\n' 'covenant_id,owner_address,tier,ui_html,ui_config,slug,is_published,featured,ui_generated_at,created_at,revision,content_digest'
      printf '%s\n' 'c1,kaspa:q,TERMINAL,<main></main>,{},page,true,false,2026-09-20,2026-09-20,1,abcd'
      ;;
    '\q') exit 0 ;;
  esac
done
SH

cat > "$TMP/bin/pg_dump" <<'SH'
#!/bin/bash
set -e
out=""
snapshot=""
args="$*"
db="${!#}"
while [ "$#" -gt 0 ]; do
  case "$1" in
    --file=*) out=${1#--file=} ;;
    --file) shift; out=${1:-} ;;
    --snapshot=*) snapshot=${1#--snapshot=} ;;
  esac
  shift
done
[ -n "$out" ]
printf '%s\n' "$args" >> "$MOCK_LOG"
[ "${MOCK_FAIL_DB:-}" != "$db" ] || exit 44
head -c 1100000 /dev/zero > "$out"
SH

cat > "$TMP/bin/chmod" <<'SH'
#!/bin/bash
set -e
if [ "${MOCK_FAIL_ROWS_CHMOD:-0}" = "1" ]; then
  for arg in "$@"; do
    case "$arg" in *.rows.partial) exit 42 ;; esac
  done
fi
exec /usr/bin/chmod "$@"
SH

chmod +x "$TMP/bin/sudo" "$TMP/bin/psql" "$TMP/bin/pg_dump" "$TMP/bin/chmod"

PATH="$TMP/bin:$PATH" \
BACKUP_ROOT="$TMP/backups" \
COVEX_BACKUP_LOCK_FILE="$TMP/backup.lock" \
COVEX_BACKUP_MIN_FREE_MB=1 \
bash "$SCRIPT"

app_dump=$(find "$TMP/backups" -maxdepth 1 -name 'covex_app_*.dump' -print -quit)
[ -n "$app_dump" ] && [ -s "$app_dump" ]
prefix=${app_dump%.dump}
stamp=${prefix##*_}
[ -s "$prefix.uis.csv" ]
[ "$(cat "$prefix.rows")" = "2 2" ]
[ "$(cat "$prefix.uis.count")" = "1 1" ]
[ "$(sha256sum "$prefix.uis.csv" | awk '{print $1}')" = "$(cat "$prefix.uis.sha256")" ]
for db in covex_wallets covex_history covex_backup; do
  [ -s "$TMP/backups/${db}_${stamp}.dump" ] \
    || { echo "successful generation omitted $db" >&2; exit 1; }
done
grep -q -- '--snapshot=00000003-0000001B-1' "$MOCK_LOG"
grep -q -- "--exclude-table-data=app.generated_uis" "$MOCK_LOG"
[ "$(grep -cF "SET TRANSACTION SNAPSHOT '00000003-0000001B-1'" "$MOCK_PSQL_LOG")" -eq 3 ]
grep -q '^PASS ' "$TMP/backups/last-backup.txt"
if find "$TMP/backups" -maxdepth 1 -name '*.partial' -print -quit | grep -q .; then
  echo 'partial artifact survived a successful generation' >&2
  exit 1
fi

mkdir -p "$TMP/failed"
if PATH="$TMP/bin:$PATH" \
   BACKUP_ROOT="$TMP/failed" \
   COVEX_BACKUP_LOCK_FILE="$TMP/failed.lock" \
   COVEX_BACKUP_MIN_FREE_MB=1 \
   MOCK_FAIL_SNAPSHOT=1 \
   bash "$SCRIPT" >/dev/null 2>&1; then
  echo 'backup passed without an exported database snapshot' >&2
  exit 1
fi
if find "$TMP/failed" -maxdepth 1 -name 'covex_app_*.dump' -print -quit | grep -q .; then
  echo 'backup published an app dump after snapshot acquisition failed' >&2
  exit 1
fi

mkdir -p "$TMP/failed-rows"
if PATH="$TMP/bin:$PATH" \
   BACKUP_ROOT="$TMP/failed-rows" \
   COVEX_BACKUP_LOCK_FILE="$TMP/failed-rows.lock" \
   COVEX_BACKUP_MIN_FREE_MB=1 \
   MOCK_FAIL_ROWS_CHMOD=1 \
   bash "$SCRIPT" >/dev/null 2>&1; then
  echo 'backup reported PASS after the required covenant-row sidecar failed' >&2
  exit 1
fi
grep -q '^FAIL ' "$TMP/failed-rows/last-backup.txt"
if find "$TMP/failed-rows" -maxdepth 1 -name '*.rows.partial' -print -quit | grep -q .; then
  echo 'failed covenant-row sidecar left a partial artifact' >&2
  exit 1
fi

mkdir -p "$TMP/failed-copy"
if PATH="$TMP/bin:$PATH" \
   BACKUP_ROOT="$TMP/failed-copy" \
   COVEX_BACKUP_LOCK_FILE="$TMP/failed-copy.lock" \
   COVEX_BACKUP_MIN_FREE_MB=1 \
   MOCK_FAIL_COPY=1 \
   bash "$SCRIPT" >/dev/null 2>&1; then
  echo 'backup reported PASS after the post-dump Studio COPY failed' >&2
  exit 1
fi
if find "$TMP/failed-copy" -maxdepth 1 \
   \( -name 'covex_app_*.dump' -o -name 'covex_app_*.uis.*' -o -name 'covex_app_*.rows' -o -name '*.partial' \) \
   -print -quit | grep -q .; then
  echo 'failed Studio COPY exposed a selectable or partial app generation' >&2
  exit 1
fi

mkdir -p "$TMP/failed-aux"
if PATH="$TMP/bin:$PATH" \
   BACKUP_ROOT="$TMP/failed-aux" \
   COVEX_BACKUP_LOCK_FILE="$TMP/failed-aux.lock" \
   COVEX_BACKUP_MIN_FREE_MB=1 \
   MOCK_FAIL_DB=covex_history \
   bash "$SCRIPT" >/dev/null 2>&1; then
  echo 'backup reported PASS after an auxiliary database dump failed' >&2
  exit 1
fi
grep -q '^FAIL ' "$TMP/failed-aux/last-backup.txt"
if find "$TMP/failed-aux" -maxdepth 1 \
   \( -name 'covex_app_*.dump' -o -name 'covex_wallets_*.dump' -o -name 'covex_history_*.dump' \
      -o -name 'covex_backup_*.dump' -o -name 'covex_app_*.uis.*' -o -name 'covex_app_*.rows' \
      -o -name '*.partial' \) -print -quit | grep -q .; then
  echo 'failed auxiliary dump exposed a selectable or partial generation' >&2
  exit 1
fi

echo 'covex-backup self-test: PASS (shared snapshot, exact sidecars, atomic artifacts, fail-closed I/O)'
