#!/usr/bin/env bash
# deploy/import-archival-covenants.sh - bounded, repeatable import of mainnet covenant history
# from a public archival covenant index.
#
# WHY: our own node is archival only from the moment the flag was enabled, so covenants created
# before that sit outside our retention window and can never be recovered from our own disk. This
# script closes that historical gap, politely, and with visible provenance:
#
#   * BOUNDED: pages of PAGE_LIMIT, hard page cap. A finite import, never a standing poller.
#   * POLITE: one request every THROTTLE_SECS; stops on the first short or empty page.
#   * HONEST: every row lands with source='import' and a description naming the origin. The
#     crawler's own rows are never touched (ON CONFLICT DO NOTHING).
#   * IDEMPOTENT-SAFE: re-running skips every already-present tx_id.
#   * NO SILENT TRUNCATION: if the page cap is reached while the source still has more, the run
#     says so loudly and exits non-zero, rather than reporting a partial import as a success.
#
# THE CAP IS NOT A CONSTANT, AND THAT IS THE LESSON HERE.
# This script was written on 2026-07-26 when the index held about 17.4k covenants, and its cap was
# set to 60 pages as "3.4x the expected page count". By 2026-08-08 the same index held 85,311, so
# that generous-looking backstop had quietly become a ceiling BELOW the real dataset: a full run
# would have stopped at 60,000 and reported success. Re-check EXPECTED_ROWS against the source
# before trusting any number this produces, and let MAX_PAGES be the safety net rather than the
# thing that decides how much data you get.
#
#   usage: sudo ./import-archival-covenants.sh [<psql-dsn>]
#     env: MAX_PAGES, PAGE_LIMIT, THROTTLE_SECS, API_BASE, NETWORK all overridable
#          (dsn defaults to local-socket covex_app as the postgres superuser)
set -euo pipefail

API_BASE="${API_BASE:-https://indexer.kaspa.com}"
PAGE_LIMIT="${PAGE_LIMIT:-1000}"
# 200 pages x 1000 = 200k, roughly 2.3x the 85,311 the source reported on 2026-08-08. Raise it when
# the source outgrows that; the run refuses rather than truncates, so the failure is visible.
MAX_PAGES="${MAX_PAGES:-200}"
THROTTLE_SECS="${THROTTLE_SECS:-1.5}"
RETRIES="${RETRIES:-4}"
DSN="${1:-covex_app}"
NETWORK="${NETWORK:-mainnet}"
UA="covex-archival-import/1.0 (+https://covex.studio)"

command -v python3 >/dev/null || { echo "python3 required"; exit 2; }
command -v psql >/dev/null || { echo "psql required"; exit 2; }

# Refuse to run before the provenance migration exists: an import without the
# source label would masquerade as crawler-verified data.
HAS_SOURCE=$(sudo -u postgres psql -tAd "$DSN" -c \
  "SELECT count(*) FROM information_schema.columns
   WHERE table_schema='app' AND table_name='covenants' AND column_name='source'" </dev/null)
if [ "$HAS_SOURCE" != "1" ]; then
  echo "REFUSING: app.covenants.source column missing (apply migration 0002 first)."
  exit 3
fi

WORK=$(mktemp -d /tmp/covex-import.XXXXXX)
trap 'rm -rf "$WORK"' EXIT
TSV="$WORK/covenants.tsv"

echo "== fetching (limit=$PAGE_LIMIT, throttle=${THROTTLE_SECS}s, cap=$MAX_PAGES pages) =="
page=0
exhausted=0
fetched=0
while [ "$page" -lt "$MAX_PAGES" ]; do
  offset=$((page * PAGE_LIMIT))
  out="$WORK/page_$page.json"

  # Retry with backoff. A full run is now ~86 requests rather than ~18, so a single transient blip
  # must not destroy the whole import. `set -e` would otherwise abort on the first failed curl.
  n=""
  attempt=1
  while [ "$attempt" -le "$RETRIES" ]; do
    if curl -sf --max-time 60 -H "User-Agent: $UA" \
         "$API_BASE/covenants?limit=$PAGE_LIMIT&offset=$offset" -o "$out"; then
      # A 200 carrying malformed JSON is a failure too, so parsing is part of the check.
      if n=$(python3 -c "import json,sys; d=json.load(open('$out')); print(len(d) if isinstance(d,list) else -1)" 2>/dev/null) \
         && [ "$n" -ge 0 ]; then
        break
      fi
    fi
    n=""
    echo "  page $page: attempt $attempt failed, retrying in $((attempt * 3))s"
    sleep "$((attempt * 3))"
    attempt=$((attempt + 1))
  done
  [ -n "$n" ] || { echo "FATAL: page $page failed $RETRIES times; aborting rather than importing a hole"; exit 4; }

  echo "  page $page: $n records"
  fetched=$((fetched + n))
  if [ "$n" -eq 0 ]; then exhausted=1; break; fi
  page=$((page + 1))
  if [ "$n" -lt "$PAGE_LIMIT" ]; then exhausted=1; break; fi
  sleep "$THROTTLE_SECS"
done

# The failure this guards against is the one that already happened once: a cap that was generous
# when it was written silently became a ceiling below the real dataset, and a truncated import
# would have looked exactly like a complete one.
if [ "$exhausted" -ne 1 ]; then
  echo
  echo "FATAL: hit the page cap ($MAX_PAGES pages, $fetched records) while the source still had more."
  echo "  This import is INCOMPLETE and is being refused rather than reported as done."
  echo "  Re-run with a higher cap, for example:  MAX_PAGES=$((MAX_PAGES * 2)) sudo $0 $DSN"
  exit 5
fi
echo "== source exhausted after $fetched records =="

echo "== mapping to app.covenants shape =="
python3 - "$WORK" "$NETWORK" > "$TSV" <<'PY'
import glob, json, sys

work, network = sys.argv[1], sys.argv[2]
DESC = ("Covenant imported from a public archival covenant index; not yet "
        "independently re-observed by the Covex crawler. Balance is "
        "verifiable live on-chain.")
# The wording dropped "Pre-launch" on 2026-08-08. It stopped being true: this script now
# backfills the whole index, not only the history that predates our own archival window, and a
# description that overstates what a row is fails the honesty rule as surely as a wrong number.

def field(rec, name):
    v = rec.get(name)
    return "" if v is None else str(v)

seen = set()
rows = 0
for path in sorted(glob.glob(work + "/page_*.json")):
    for rec in json.load(open(path)):
        txid = field(rec, "genesisTxidHex").strip().lower()
        addr = field(rec, "address").strip()
        if not txid or not addr or txid in seen:
            continue  # PK-less or duplicate records cannot be imported
        seen.add(txid)
        sompi = rec.get("totalAmountSompi") or 0
        status = field(rec, "classificationStatus")
        claimed = field(rec, "claimedTemplate").strip().lower()
        kind = field(rec, "classificationKind").strip().lower()
        ctype = claimed if (rec.get("claimVerified") and claimed) else (kind or "unknown")
        created_ms = rec.get("createdAtMs") or 0
        active = 1 if (rec.get("activeUtxos") or 0) > 0 else 0
        out = [
            txid,                                  # tx_id
            addr,                                  # address
            repr(float(sompi) / 1e8),              # amount_kaspa
            field(rec, "scriptHashHex").lower(),   # script_hash
            ctype,                                 # covenant_type
            "P2SH Commitments",                    # category (opaque-honest bucket)
            DESC,                                  # description
            "EXPLORER",                            # verified_tier (auto-indexed)
            str(active),                           # is_active
            str(int(created_ms) // 1000),          # timestamp (s)
            network,                               # network
            "import",                              # source
        ]
        cleaned = [c.replace("\t", " ").replace("\n", " ").replace("\r", " ") for c in out]
        print("\t".join(cleaned))
        rows += 1
print(f"mapped {rows} unique rows", file=sys.stderr)
PY

MAPPED=$(wc -l < "$TSV")
# \copy reads the TSV as the postgres OS user; a root-owned 0700 mktemp dir is
# invisible to it. Open the path for the duration of the run (dir is wiped on exit).
chmod 755 "$WORK"
chmod 644 "$TSV"
echo "== staging + insert ($MAPPED rows) =="
BEFORE=$(sudo -u postgres psql -tAd "$DSN" -c "SELECT count(*) FROM app.covenants WHERE source='import'" </dev/null)
sudo -u postgres psql -v ON_ERROR_STOP=1 -d "$DSN" <<SQL
CREATE TEMP TABLE staging_import (
    tx_id text, address text, amount_kaspa double precision, script_hash text,
    covenant_type text, category text, description text, verified_tier text,
    is_active smallint, ts bigint, network text, source text
);
\\copy staging_import FROM '$TSV' WITH (FORMAT text)
INSERT INTO app.covenants
    (tx_id, address, amount_kaspa, script_hash, covenant_type, category,
     description, verified_tier, is_active, timestamp, network, source)
SELECT tx_id, address, amount_kaspa, script_hash, covenant_type, category,
       description, verified_tier, is_active, ts, network, source
FROM staging_import
ON CONFLICT (tx_id) DO NOTHING;
SQL
AFTER=$(sudo -u postgres psql -tAd "$DSN" -c "SELECT count(*) FROM app.covenants WHERE source='import'" </dev/null)
echo "== RESULT: imported rows before=$BEFORE after=$AFTER (+$((AFTER - BEFORE))); fetched+mapped=$MAPPED =="
echo "rows already present (crawler-owned or prior run) were left untouched."
