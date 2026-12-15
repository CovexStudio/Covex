#!/usr/bin/env bash
# deploy/reclassify-covenants.sh - bounded, repeatable reclassification of indexed covenant
# rows from the public archival covenant index. Supersedes enrich-imported-categories.sh
# (deleted with this script's introduction), which only ever touched source='import' rows
# and predates the index publishing per-record templates.
#
# WHY: the index now serves a per-record `template` ("KRC-20-transfer", "KNS-create", ...)
# and a structured `constructor` for every REVEALED inscription, which is real, content-based
# classification. Before this script, 81k of our 90k rows rendered as an undifferentiated
# "Script Commitment", crawler-observed rows never received any classification at all, and
# KRC-721 / KNS rows sat wrongly lumped under 'Inscriptions'.
#
# WHAT IT WRITES, per index record with classificationKind == 'inscription':
#   covenant_type := lower(template)                  when the index matched a template
#                    lower(inscriptionProtocol)       else, when the protocol is known
#                    'inscription'                    else
#   category      := 'KRC-20' | 'KRC-721' | 'KNS' by protocol, else 'Inscriptions'
#   classification_source := 'external-index'   (migration 0006; the covenant page uses it
#                                                to say the classification is adopted,
#                                                never our own chain observation)
# claimVerified records with a claimedTemplate map to category 'Claimed Covenants' (the
# same category the in-app claim flow writes). Everything else - unrevealed or unmatched
# scripts - is left untouched and stays an honest opaque commitment.
#
# RETRACTIONS CONVERGE TOO: a row carrying an inscription-family type that today's index
# no longer classifies is DOWNGRADED back to an opaque commitment in the same run. A
# classification we adopted is only as good as its source's current answer; keeping a
# stale claim the source has withdrawn would be presenting third-party data the third
# party no longer stands behind. (The fetch is all-or-refuse, so a partial fetch can
# never masquerade as a mass retraction.)
#
# WHAT IT CAN NEVER TOUCH, enforced IN SQL, not by fetch-side filtering:
#   * rows whose classification_source is 'deploy-record' or 'owner' (a Covex deploy record
#     and a creator's own category always outrank an adopted third-party classification);
#   * rows whose covenant_type is not one of the structural/index-derived shapes (belt and
#     braces for the insert-to-stamp window on deploy writes).
# Unlike the superseded script it deliberately covers BOTH source='import' AND
# source='crawler' rows: observation provenance stays in `source`, classification
# provenance now has its own labeled column, so adopting the index's content-based
# classification no longer misrepresents who saw the covenant.
#
# Same politeness + honesty contract as deploy/import-archival-covenants.sh:
#   * BOUNDED: pages of PAGE_LIMIT, hard page cap; a finite pass, never a poller.
#   * POLITE: one request every THROTTLE_SECS, retries with backoff, named UA.
#   * NO SILENT TRUNCATION: hitting the page cap while the source has more refuses
#     loudly (exit 5) instead of reporting a partial pass as done.
#   * IDEMPOTENT: the new values are a pure function of the index records, so
#     re-running converges to the same state. Re-run it whenever the index has had
#     time to classify newly revealed scripts; each run is a fresh full derivation.
#
#   usage: sudo ./reclassify-covenants.sh [<psql-dsn>]
#     env: MAX_PAGES, PAGE_LIMIT, THROTTLE_SECS, RETRIES, API_BASE all overridable
#          RECLASSIFY_MAX_RETRACT_PCT (default 20), RECLASSIFY_RETRACT_FLOOR (default 100),
#          RECLASSIFY_FORCE_RETRACT=1 to apply a mass retraction you have verified by hand
#          RECLASSIFY_DRY_RUN=1 to derive everything and print what WOULD change without
#          writing a single row (the generated SQL is left on disk for you to read)
#          (dsn defaults to local-socket covex_app as the postgres superuser)
#
# Exit codes: 0 done | 2 cannot observe | 3 schema missing | 4 fetch failed | 5 page cap
#             6 retraction cap refused (upgrades WERE applied; see below) | 7 lock held
set -euo pipefail

# ONE RUN AT A TIME. The pass is idempotent, so an overlap would not corrupt data, but two
# interleaved fetches hammer a third party for nothing and two interleaved logs are unreadable.
# The lock dies with the process (flock releases on fd close), so a killed run self-heals; a
# WEDGED run surfaces as exit 7 on the next timer fire, which alerts - never silence.
LOCK_FILE="${RECLASSIFY_LOCK_FILE:-/var/lock/covex-reclassify.lock}"
exec 9>"$LOCK_FILE" || { echo "cannot open lock file $LOCK_FILE"; exit 2; }
if ! flock -n 9; then
  echo "REFUSING: another reclassification run holds $LOCK_FILE (exit 7)."
  exit 7
fi

# ── retraction cap ──────────────────────────────────────────────────────────────
# The retraction half exists so a claim the index withdrew does not linger; the CAP
# exists so a broken upstream cannot mass-downgrade us. If the index's classification
# pipeline regresses (serves everything as unknown for a day), a capless run would
# strip thousands of correct labels, then restore them the next day - flapping that
# looks like data loss to anyone watching. The verdict is a pure function so the
# selftest can grade every branch without a database.
#   would   - rows whose classification would be retracted this run
#   current - replaceable index-derived rows in the database right now
#   cap_pct - largest tolerated retraction, percent of current
#   floor   - below this many current rows the cap is meaningless (tiny installs,
#             first runs): always allow
#   force   - operator override after verifying a mass retraction by hand
# RECLASSIFY-VERDICT-BEGIN (extracted verbatim by the selftest; keep the markers)
retraction_verdict() {
  local would="$1" current="$2" cap_pct="$3" floor="$4" force="$5"
  if [ "$force" = "1" ]; then echo allow; return; fi
  if [ "$current" -lt "$floor" ]; then echo allow; return; fi
  if [ $((would * 100)) -le $((current * cap_pct)) ]; then echo allow; return; fi
  echo refuse
}
# RECLASSIFY-VERDICT-END

API_BASE="${API_BASE:-https://indexer.kaspa.com}"
PAGE_LIMIT="${PAGE_LIMIT:-1000}"   # what we ASK for; the source may cap it lower, see below
# THE SOURCE CAPS A PAGE BELOW WHAT IS ASKED FOR, and that is what broke this pass.
# Measured 2026-09-03: a request for limit=1000 comes back with 200 records. The loop below
# used to treat "fewer than PAGE_LIMIT" as "the source is exhausted", so the very FIRST full
# page ended the fetch. A run over ~92,054 records reclassified from 200 of them, and the only
# thing between that and 15,646 wrong deletions was the 20% mass-retraction guard, which
# refused and left the unit failed. The guard did its job; the fetch was the bug.
#
# The loop now LEARNS the page size from the first page and compares against that, so a future
# change to the cap adapts instead of truncating again, and the exit-5 "no silent truncation"
# check still backstops it.
#
# The cap is the safety net, never the thing that decides how much data you get: the run refuses
# rather than truncates, so raise it when the source outgrows it (the import script's 60-page cap
# silently became a ceiling once; see its header for that lesson).
#
# MEASURED 2026-09-05, and it corrects the number this file used to carry. The 92,054 figure was
# from 2026-08-12 and the index has since more than doubled: a real dry run exhausted the source
# after 208,889 records, and probing it directly still returns full pages at offset 190,000 and
# nothing at 210,000. So a full pass is about 1,045 pages, not the ~461 this comment claimed.
#
# That left 1200 as only ~1.15x headroom, not the ~2.6x it was chosen for, which is how a cap that
# looks generous quietly becomes a ceiling: one ordinary growth spurt and the pass exits 5 and the
# unit goes red. 3000 pages is 600k records, comfortably ahead of the growth rate, and it costs
# nothing when unused because the walk stops when the SOURCE is exhausted. The cap only ever bites
# a runaway.
#
# RUNTIME: ~1,045 pages at THROTTLE_SECS=1.5 is about 25 minutes in throttle alone, measured end
# to end on the box. That is the honest cost of reading a 200k-record index that pages at 200.
MAX_PAGES="${MAX_PAGES:-3000}"
THROTTLE_SECS="${THROTTLE_SECS:-1.5}"
RETRIES="${RETRIES:-4}"
DSN="${1:-covex_app}"
UA="covex-reclassify/1.0 (+https://covex.studio)"

command -v python3 >/dev/null || { echo "python3 required"; exit 2; }
command -v psql >/dev/null || { echo "psql required"; exit 2; }

# Refuse to run before the provenance columns exist: without `source` (migration 0002)
# and `classification_source` (migration 0006) this script could not label what it
# writes, and an unlabeled third-party classification is the thing this design forbids.
HAS_COLS=$(sudo -u postgres psql -tAd "$DSN" -c \
  "SELECT count(*) FROM information_schema.columns
   WHERE table_schema='app' AND table_name='covenants'
     AND column_name IN ('source','classification_source')" </dev/null)
if [ "$HAS_COLS" != "2" ]; then
  echo "REFUSING: app.covenants needs both 'source' (migration 0002) and"
  echo "          'classification_source' (migration 0006). Deploy the backend first."
  exit 3
fi

WORK=$(mktemp -d /tmp/covex-reclassify.XXXXXX)
trap 'rm -rf "$WORK"' EXIT
TSV="$WORK/reclassify.tsv"

echo "== fetching (limit=$PAGE_LIMIT, throttle=${THROTTLE_SECS}s, cap=$MAX_PAGES pages) =="
# RECLASSIFY-PAGING-BEGIN
# page_exhausted <records_on_this_page> <effective_page_size>  ->  "yes" | "no"
#
# The decision that got this wrong, isolated so it can be driven by the selftest rather than
# only by a live API. The old inline form compared the returned count against PAGE_LIMIT, the
# number we ASK for. The source caps a page at its own maximum regardless (measured 2026-09-03:
# ask 1000, receive 200), so the first full page looked like the end of the data and a pass over
# ~92,054 records ran on 200 of them.
#
# An empty page is the end. A SHORT page is the end only when it is short against the size this
# source has actually been serving, which the caller learns from the first page.
page_exhausted() {
  local n="$1" eff="$2"
  [ "$n" -eq 0 ] && { echo yes; return 0; }
  if [ -n "$eff" ] && [ "$n" -lt "$eff" ]; then echo yes; return 0; fi
  echo no
}
# RECLASSIFY-PAGING-END

# RECLASSIFY-OFFSET-BEGIN
# Where the next page starts. The ONLY correct answer is "after what we actually received".
# It used to be page*PAGE_LIMIT, the number we ASK for, which skips every record between what
# the source served and what we requested: 800 of every 1000, silently, while still reaching
# the end of the index and so still looking complete to the no-truncation guard.
next_offset() {
  local cur="$1" got="$2"
  echo $(( cur + got ))
}
# RECLASSIFY-OFFSET-END

# RECLASSIFY-APPLY-BEGIN
# Whether this run is allowed to touch the database at all. Deliberately the FIRST thing
# checked at the write boundary and deliberately fail-safe: anything other than an explicit
# "0" reports instead of writing, so a typo in the environment cannot turn a look into a
# 92,000-row write. RECLASSIFY_DRY_RUN unset means 0, because the normal invocation from the
# systemd unit passes no environment at all and must keep working exactly as before.
apply_verdict() {
  local dry="$1"
  [ -z "$dry" ] && { echo apply; return 0; }
  [ "$dry" = "0" ] && { echo apply; return 0; }
  echo report
}
# RECLASSIFY-APPLY-END

page=0
offset=0
exhausted=0
fetched=0
effective_page=""   # the source's real page size, learned from the first page it serves
while [ "$page" -lt "$MAX_PAGES" ]; do
  out="$WORK/page_$page.json"

  # Retry with backoff; a full run is ~92 requests and one transient blip must not
  # destroy it. A 200 carrying malformed JSON is a failure too, so parsing is part
  # of the check.
  n=""
  attempt=1
  while [ "$attempt" -le "$RETRIES" ]; do
    if curl -sf --max-time 60 -H "User-Agent: $UA" \
         "$API_BASE/covenants?limit=$PAGE_LIMIT&offset=$offset" -o "$out"; then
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
  [ -n "$n" ] || { echo "FATAL: page $page failed $RETRIES times; aborting rather than reclassifying from a hole"; exit 4; }

  echo "  page $page: $n records"
  fetched=$((fetched + n))
  offset=$(next_offset "$offset" "$n")
  # Learn the source's REAL page size from the first page it serves, and judge exhaustion
  # against that rather than against the limit we asked for. Asking for 1000 and being given
  # 200 is not the source running out; it is the source paging. See page_exhausted above.
  if [ -z "$effective_page" ] && [ "$n" -gt 0 ]; then
    effective_page="$n"
    [ "$n" -lt "$PAGE_LIMIT" ] && echo "  (the source pages at $n, not the $PAGE_LIMIT requested; judging exhaustion against $n)"
  fi
  page=$((page + 1))
  if [ "$(page_exhausted "$n" "$effective_page")" = "yes" ]; then exhausted=1; break; fi
  sleep "$THROTTLE_SECS"
done

if [ "$exhausted" -ne 1 ]; then
  echo
  echo "FATAL: hit the page cap ($MAX_PAGES pages, $fetched records) while the source still had more."
  echo "  A reclassification from a partial fetch would silently skip the tail of the index."
  echo "  Re-run with a higher cap, for example:  MAX_PAGES=$((MAX_PAGES * 2)) sudo $0 $DSN"
  exit 5
fi
echo "== source exhausted after $fetched records =="

echo "== deriving (covenant_type, category) per classified record =="
python3 - "$WORK" > "$TSV" <<'PY'
import glob, json, sys

work = sys.argv[1]

def field(rec, name):
    v = rec.get(name)
    return "" if v is None else str(v)

def protocol_of(rec):
    p = field(rec, "inscriptionProtocol").strip().lower()
    if p:
        return p
    ctor = rec.get("constructor")
    if isinstance(ctor, dict) and ctor.get("p") is not None:
        return str(ctor["p"]).strip().lower()
    return ""

def category_of(protocol):
    if "krc-20" in protocol or "krc20" in protocol:
        return "KRC-20"
    if "krc-721" in protocol or "krc721" in protocol:
        return "KRC-721"
    # The index reports KNS as inscriptionProtocol 'KNS' with constructor.p 'domain'.
    if "kns" in protocol or protocol == "domain":
        return "KNS"
    return "Inscriptions"

seen = set()
rows = 0
skipped = 0
for path in sorted(glob.glob(work + "/page_*.json")):
    for rec in json.load(open(path)):
        txid = field(rec, "genesisTxidHex").strip().lower()
        if not txid or txid in seen:
            continue  # PK-less or duplicate records cannot be matched
        seen.add(txid)
        kind = field(rec, "classificationKind").strip().lower()
        template = field(rec, "template").strip().lower()
        claimed = field(rec, "claimedTemplate").strip().lower()
        if kind == "inscription":
            protocol = protocol_of(rec)
            category = category_of(protocol)
            # The protocol fallback id comes from the CATEGORY bucket, never the raw
            # protocol string: KNS shows up as constructor.p 'domain', and 'domain'
            # is not a sanctioned covenant_type id while 'kns' is.
            fallback = {"KRC-20": "krc-20", "KRC-721": "krc-721", "KNS": "kns"}
            new_type = template or fallback.get(category, "inscription")
        elif rec.get("claimVerified") and claimed:
            # Zero such records exist as of 2026-08-12 (the index stopped verifying
            # claims); kept so a re-run stays correct if verification returns. Same
            # category the in-app claim flow writes, so claimed things live together.
            new_type = claimed
            category = "Claimed Covenants"
        else:
            skipped += 1
            continue  # unrevealed or unmatched: stays an honest opaque commitment
        out = [txid, new_type, category]
        cleaned = [c.replace("\t", " ").replace("\n", " ").replace("\r", " ") for c in out]
        print("\t".join(cleaned))
        rows += 1
print(f"derived {rows} classifications; {skipped} records stay opaque", file=sys.stderr)
PY

MAPPED=$(wc -l < "$TSV")
# \copy reads the TSV as the postgres OS user; a root-owned 0700 mktemp dir is
# invisible to it. Open the path for the duration of the run (dir is wiped on exit).
chmod 755 "$WORK"
chmod 644 "$TSV"

echo "== distribution BEFORE (source x category) =="
sudo -u postgres psql -d "$DSN" -c \
  "SELECT source, category, count(*) FROM app.covenants GROUP BY 1,2 ORDER BY 3 DESC" </dev/null

# ── grade the retraction before applying anything ───────────────────────────────
# The id set counted here and the retraction UPDATE below MUST describe the same rows:
# an inscription-family covenant_type whose classification_source is still replaceable.
# If you edit one, edit the other in the same commit.
RETRACT_CAP_PCT="${RECLASSIFY_MAX_RETRACT_PCT:-20}"
RETRACT_FLOOR="${RECLASSIFY_RETRACT_FLOOR:-100}"
FORCE_RETRACT="${RECLASSIFY_FORCE_RETRACT:-0}"
DRY_RUN="${RECLASSIFY_DRY_RUN:-0}"
sudo -u postgres psql -tAd "$DSN" -c \
  "SELECT tx_id FROM app.covenants
   WHERE classification_source IN ('structural', 'external-index')
     AND (covenant_type IN ('inscription', 'krc-20', 'krc-721', 'kns')
          OR covenant_type LIKE 'krc-20-%'
          OR covenant_type LIKE 'krc-721-%'
          OR covenant_type LIKE 'kns-%')" </dev/null | sort -u > "$WORK/db_family_ids.txt"
cut -f1 "$TSV" | sort -u > "$WORK/tsv_ids.txt"
CURRENT=$(wc -l < "$WORK/db_family_ids.txt")
WOULD_RETRACT=$(comm -23 "$WORK/db_family_ids.txt" "$WORK/tsv_ids.txt" | wc -l)
VERDICT=$(retraction_verdict "$WOULD_RETRACT" "$CURRENT" "$RETRACT_CAP_PCT" "$RETRACT_FLOOR" "$FORCE_RETRACT")
echo "== retraction check: $WOULD_RETRACT of $CURRENT index-derived rows would downgrade (cap ${RETRACT_CAP_PCT}%, floor $RETRACT_FLOOR, force $FORCE_RETRACT) -> $VERDICT =="

APPLY_SQL="$WORK/apply.sql"
cat > "$APPLY_SQL" <<SQL
CREATE TEMP TABLE staging_reclassify (
    tx_id text, new_type text, new_category text
);
\\copy staging_reclassify FROM '$TSV' WITH (FORMAT text)
-- One atomic UPDATE. The guards live IN SQL so no fetch-side mistake can widen them:
--   * classification_source: only structural guesses and prior index adoptions are
--     replaceable; 'deploy-record' and 'owner' always win.
--   * covenant_type shape: only the structural opaque ids and index-derived ids are
--     replaceable, so a deploy record is safe even inside its insert-to-stamp window.
--   * no-op rows are excluded so an idempotent re-run reports 0 instead of rewriting
--     every row it already wrote.
UPDATE app.covenants AS c
SET covenant_type = s.new_type,
    category      = s.new_category,
    classification_source = 'external-index'
FROM staging_reclassify AS s
WHERE c.tx_id = s.tx_id
  AND c.classification_source IN ('structural', 'external-index')
  AND (c.covenant_type IN ('', 'unknown', 'p2sh-commitment', 'raw-covenant',
                           'generic-covenant', 'inscription', 'krc-20', 'krc-721', 'kns')
       OR c.covenant_type LIKE 'krc-20-%'
       OR c.covenant_type LIKE 'krc-721-%'
       OR c.covenant_type LIKE 'kns-%')
  AND (c.covenant_type <> s.new_type
       OR c.category <> s.new_category
       OR c.classification_source <> 'external-index');
SQL
if [ "$VERDICT" = "allow" ]; then
  cat >> "$APPLY_SQL" <<SQL
-- The retraction half: an inscription-family classification the index no longer
-- states this run goes back to an honest opaque commitment. Same two guards; the
-- type-shape list is what scopes this to index-derived claims, so a deploy record
-- or an owner category can never be downgraded by it. This block is appended ONLY
-- when the retraction verdict above said allow.
UPDATE app.covenants AS c
SET covenant_type = 'p2sh-commitment',
    category      = 'P2SH Commitments',
    classification_source = 'structural'
WHERE c.classification_source IN ('structural', 'external-index')
  AND (c.covenant_type IN ('inscription', 'krc-20', 'krc-721', 'kns')
       OR c.covenant_type LIKE 'krc-20-%'
       OR c.covenant_type LIKE 'krc-721-%'
       OR c.covenant_type LIKE 'kns-%')
  AND NOT EXISTS (SELECT 1 FROM staging_reclassify s WHERE s.tx_id = c.tx_id);
SQL
fi
chmod 644 "$APPLY_SQL"

if [ "$(apply_verdict "$DRY_RUN")" = "report" ]; then
  KEEP_SQL="/tmp/reclassify-would-apply.$(date -u +%Y%m%dT%H%M%SZ).sql"
  cp "$APPLY_SQL" "$KEEP_SQL" 2>/dev/null || KEEP_SQL="(could not copy; see $APPLY_SQL before this script exits)"
  echo
  echo "== DRY RUN: nothing was written =="
  echo "  candidate rows derived from the index : $MAPPED"
  echo "  index-derived rows currently in the db: $CURRENT"
  echo "  of those, would DOWNGRADE             : $WOULD_RETRACT (cap ${RETRACT_CAP_PCT}%, floor $RETRACT_FLOOR)"
  echo "  retraction verdict                    : $VERDICT"
  if [ "$VERDICT" = "refuse" ]; then
    echo "  -> a real run would apply the upgrades and REFUSE the downgrades (exit 6)."
  else
    echo "  -> a real run would apply both the upgrades and the downgrades."
  fi
  echo "  the exact SQL a real run would execute: $KEEP_SQL"
  echo "  re-run without RECLASSIFY_DRY_RUN to apply it."
  exit 0
fi

echo "== staging + update ($MAPPED candidate rows) =="
sudo -u postgres psql -v ON_ERROR_STOP=1 -d "$DSN" -f "$APPLY_SQL"

echo "== distribution AFTER (source x category) =="
sudo -u postgres psql -d "$DSN" -c \
  "SELECT source, category, count(*) FROM app.covenants GROUP BY 1,2 ORDER BY 3 DESC" </dev/null
echo "== covenant_type distribution AFTER (top 25) =="
sudo -u postgres psql -d "$DSN" -c \
  "SELECT covenant_type, classification_source, count(*) FROM app.covenants GROUP BY 1,2 ORDER BY 3 DESC LIMIT 25" </dev/null

if [ "$VERDICT" = "refuse" ]; then
  echo
  echo "RETRACTION REFUSED (exit 6): the index stopped stating $WOULD_RETRACT of $CURRENT"
  echo "  previously classified rows in one run, above the ${RETRACT_CAP_PCT}% cap. Upgrades WERE"
  echo "  applied; the stale-looking classifications were kept. If the mass retraction is real"
  echo "  (verify a few rows against the index by hand), re-run with RECLASSIFY_FORCE_RETRACT=1."
  exit 6
fi
echo "== DONE: deploy-record and owner classifications untouched; re-running converges. =="
