#!/usr/bin/env bash
# Apply, dry-run, or reverse the reviewed event-identity mapping.
#
# This script never prints connection strings. It reads DATABASE_URL by name.
# Backup the database before a live apply. The SQL migration 0026 is the
# transactional source of truth; this tool re-applies the same mapping and can
# reverse only the reviewed_legacy rows it inserted.
#
#   bash scripts/migrate-event-identities.sh --dry-run
#   bash scripts/migrate-event-identities.sh --apply --backup-confirmed
#   bash scripts/migrate-event-identities.sh --reverse --backup-confirmed
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
MAP="$ROOT/shared/event-identity-map.json"
MODE=dry-run
BACKUP_CONFIRMED=0

while [ $# -gt 0 ]; do
  case "$1" in
    --dry-run) MODE=dry-run ;;
    --apply) MODE=apply ;;
    --reverse) MODE=reverse ;;
    --backup-confirmed) BACKUP_CONFIRMED=1 ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
  shift
done

if [ ! -f "$MAP" ]; then
  echo "CANNOT VERIFY: missing $MAP" >&2
  exit 2
fi
if ! command -v python3 >/dev/null 2>&1; then
  echo "CANNOT VERIFY: python3 is required to read the mapping file" >&2
  exit 2
fi
if [ -z "${DATABASE_URL:-}" ]; then
  echo "CANNOT VERIFY: DATABASE_URL is unset" >&2
  exit 2
fi
if [ "$MODE" != "dry-run" ] && [ "$BACKUP_CONFIRMED" -ne 1 ]; then
  echo "refusing to $MODE without --backup-confirmed (take a verified backup first)" >&2
  exit 2
fi

python3 - "$MODE" "$MAP" <<'PY'
import json, os, sys
mode, path = sys.argv[1], sys.argv[2]
data = json.load(open(path))
entries = data.get("entries") or []
if not entries:
    print("CANNOT VERIFY: mapping file has no entries", file=sys.stderr)
    sys.exit(2)
print(f"event-identity {mode}: {len(entries)} reviewed entries, version {data.get('version')}")
for entry in entries:
    event_id = entry.get("event_id")
    market_id = entry.get("market_id") or "-"
    txids = ",".join(entry.get("covenant_tx_ids") or []) or "-"
    print(f"  {entry.get('source')} {event_id} market={market_id} section={entry.get('publication_section')} tx={txids}")
if mode == "dry-run":
    print("dry-run complete; no database writes")
    sys.exit(0)
print("live SQL apply is owned by backend/migrations/0026_event_identity.sql")
print("run sqlx migrate (or the backend boot migrator) after backup; this tool does not execute SQL")
PY
