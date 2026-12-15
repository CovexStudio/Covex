#!/usr/bin/env bash
# deploy/reclassify-covenants.selftest.sh - proves the classification mapping inside
# deploy/reclassify-covenants.sh derives exactly what it claims to, and proves the
# proof itself can go red (rule 6: a gate is not trusted until it has been watched
# failing). No network, no psql: this grades the script's OWN embedded mapping code,
# extracted verbatim, against fixture index pages.
#
# What is demanded, and why each case exists:
#   * a matched template -> the lowercased template id + its protocol category
#     (KRC-721-transfer -> krc-721-transfer / KRC-721);
#   * protocol without a template -> the protocol fallback id (krc-20 / KRC-20);
#   * a bare inscription (no protocol anywhere) -> inscription / Inscriptions;
#   * KNS through BOTH spellings the index uses (inscriptionProtocol 'KNS', and
#     constructor.p 'domain' with a null protocol);
#   * unknown/unmatched and unknown/unrevealed records contribute NOTHING (an opaque
#     commitment must never gain a claimed type);
#   * a verified template claim -> 'Claimed Covenants';
#   * a duplicate txid and a txid-less record are dropped, not double-written.
#   * MUTATION PROOF: a poisoned copy of the mapping (KRC-721 bucket rerouted to
#     'Inscriptions') MUST be caught by the same comparison, or the comparison
#     is decoration and this selftest exits 1.
#   * THE RETRACTION-CAP VERDICT, every branch: allow at zero, allow exactly at the
#     cap, refuse one row over it, refuse a blanked index, allow under force, allow
#     under the floor. The verdict is what stands between a regressed upstream and a
#     mass downgrade of correct labels, so all six edges are demanded.
#
# Exit: 0 proven, 1 a demand failed, 2 could not observe (missing interpreter/script).
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SCRIPT="$HERE/reclassify-covenants.sh"
[ -f "$SCRIPT" ] || { echo "SELFTEST CANNOT OBSERVE: $SCRIPT missing"; exit 2; }

# The box runs python3; this selftest also accepts a bare `python` so the mapping is
# graded on Windows dev checkouts too. No interpreter at all is exit 2, never a pass.
PY_BIN="$(command -v python3 || command -v python || true)"
[ -n "$PY_BIN" ] || { echo "SELFTEST CANNOT OBSERVE: no python3/python interpreter"; exit 2; }

WORK=$(mktemp -d "${TMPDIR:-/tmp}/covex-reclassify-selftest.XXXXXX")
trap 'rm -rf "$WORK"' EXIT

# ── extract the script's own mapping code, verbatim ─────────────────────────────
# The mapping lives in the single <<'PY' heredoc. Grading a COPY would let the copy
# and the script drift apart, which is failure shape 6(b); extracting at run time
# cannot drift.
sed -n "/<<'PY'\$/,/^PY\$/p" "$SCRIPT" | sed '1d;$d' > "$WORK/mapping.py"
[ -s "$WORK/mapping.py" ] || { echo "SELFTEST CANNOT OBSERVE: PY heredoc not found in $SCRIPT"; exit 2; }
grep -q "classificationKind" "$WORK/mapping.py" || {
  echo "SELFTEST CANNOT OBSERVE: extracted heredoc is not the mapping"; exit 2; }

# ── fixture index pages ─────────────────────────────────────────────────────────
mkdir -p "$WORK/fixtures"
cat > "$WORK/fixtures/page_0.json" <<'JSON'
[
  {"genesisTxidHex": "AA01", "classificationKind": "inscription", "classificationStatus": "matched",
   "template": "KRC-721-transfer", "inscriptionProtocol": "KRC-721",
   "constructor": {"op": "transfer", "p": "krc-721", "tick": "WOLF"}},
  {"genesisTxidHex": "aa02", "classificationKind": "inscription", "classificationStatus": "matched",
   "template": null, "inscriptionProtocol": "KRC-20", "constructor": null},
  {"genesisTxidHex": "aa03", "classificationKind": "inscription", "classificationStatus": "matched",
   "template": null, "inscriptionProtocol": null, "constructor": null},
  {"genesisTxidHex": "aa04", "classificationKind": "inscription", "classificationStatus": "matched",
   "template": "KNS-create", "inscriptionProtocol": "KNS",
   "constructor": {"op": "create", "p": "domain"}},
  {"genesisTxidHex": "aa05", "classificationKind": "inscription", "classificationStatus": "matched",
   "template": null, "inscriptionProtocol": null,
   "constructor": {"op": "list", "p": "domain"}},
  {"genesisTxidHex": "aa06", "classificationKind": "unknown", "classificationStatus": "unmatched",
   "template": null, "inscriptionProtocol": null, "constructor": null},
  {"genesisTxidHex": "aa07", "classificationKind": "unknown", "classificationStatus": "unrevealed",
   "template": null, "inscriptionProtocol": null, "constructor": null},
  {"genesisTxidHex": "aa08", "classificationKind": "unknown", "classificationStatus": "unmatched",
   "claimVerified": true, "claimedTemplate": "TimeLockVault",
   "template": null, "inscriptionProtocol": null, "constructor": null},
  {"genesisTxidHex": "aa01", "classificationKind": "inscription", "classificationStatus": "matched",
   "template": "KRC-20-mint", "inscriptionProtocol": "KRC-20", "constructor": null},
  {"genesisTxidHex": "", "classificationKind": "inscription", "classificationStatus": "matched",
   "template": "KRC-20-mint", "inscriptionProtocol": "KRC-20", "constructor": null}
]
JSON

# Every demanded row, and nothing else. aa01 keeps its FIRST record (the duplicate
# KRC-20-mint echo must lose); aa06/aa07 and the txid-less record must be absent.
cat > "$WORK/expected.tsv" <<'TSV'
aa01	krc-721-transfer	KRC-721
aa02	krc-20	KRC-20
aa03	inscription	Inscriptions
aa04	kns-create	KNS
aa05	kns	KNS
aa08	timelockvault	Claimed Covenants
TSV

# ── the mapping derives exactly the demanded rows ───────────────────────────────
# tr -d '\r': Windows Python emits CRLF on a redirected stdout, the box's python3
# emits LF; the comparison grades CONTENT, not the host's newline convention.
"$PY_BIN" "$WORK/mapping.py" "$WORK/fixtures" 2> "$WORK/stderr.txt" | tr -d '\r' > "$WORK/got.tsv"
if ! diff -u "$WORK/expected.tsv" "$WORK/got.tsv"; then
  echo "SELFTEST FAILED: mapping output differs from the demanded classification"
  cat "$WORK/stderr.txt"
  exit 1
fi
grep -q "derived 6 classifications; 2 records stay opaque" "$WORK/stderr.txt" || {
  echo "SELFTEST FAILED: census line wrong or missing:"; cat "$WORK/stderr.txt"; exit 1; }

# ── mutation proof: the comparison itself can go red ────────────────────────────
# Reroute the KRC-721 bucket to 'Inscriptions' (the exact wrong lumping this work
# removed from production data) and demand the SAME diff catches it.
sed 's/return "KRC-721"/return "Inscriptions"/' "$WORK/mapping.py" > "$WORK/mutated.py"
if cmp -s "$WORK/mapping.py" "$WORK/mutated.py"; then
  echo "SELFTEST FAILED: mutation did not apply (mapping shape changed?)"; exit 1
fi
"$PY_BIN" "$WORK/mutated.py" "$WORK/fixtures" 2>/dev/null | tr -d '\r' > "$WORK/mutated.tsv"
if diff -q "$WORK/expected.tsv" "$WORK/mutated.tsv" >/dev/null; then
  echo "SELFTEST FAILED: a mislabeling mutation passed the comparison; the expectations grade nothing"
  exit 1
fi

# ── the retraction-cap verdict, every branch ────────────────────────────────────
# Extracted verbatim between its markers, same no-drift rule as the mapping.
sed -n '/# RECLASSIFY-VERDICT-BEGIN/,/# RECLASSIFY-VERDICT-END/p' "$SCRIPT" > "$WORK/verdict.sh"
grep -q 'retraction_verdict()' "$WORK/verdict.sh" || {
  echo "SELFTEST CANNOT OBSERVE: retraction_verdict not found between its markers"; exit 2; }
# shellcheck disable=SC1091
source "$WORK/verdict.sh"
demand_verdict() {
  local got
  got=$(retraction_verdict "$1" "$2" "$3" "$4" "$5")
  if [ "$got" != "$6" ]; then
    echo "SELFTEST FAILED: retraction_verdict($1, $2, cap=$3%, floor=$4, force=$5) said '$got', demanded '$6'"
    exit 1
  fi
}
demand_verdict 0    9000 20 100 0 allow    # nothing to retract
demand_verdict 1800 9000 20 100 0 allow    # exactly at the 20% cap
demand_verdict 1801 9000 20 100 0 refuse   # one row over the cap
demand_verdict 9000 9000 20 100 0 refuse   # a blanked index must never mass-downgrade
demand_verdict 9000 9000 20 100 1 allow    # operator force override, verified by hand
demand_verdict 50   60   20 100 0 allow    # below the floor the cap grades nothing

# ── the paging decision, including the exact shape that broke the 2026-09-02 run ────────────
# Extracted verbatim between its markers, same no-drift rule as the mapping above.
sed -n '/# RECLASSIFY-PAGING-BEGIN/,/# RECLASSIFY-PAGING-END/p' "$SCRIPT" > "$WORK/paging.sh"
grep -q 'page_exhausted()' "$WORK/paging.sh" || {
  echo "SELFTEST CANNOT OBSERVE: page_exhausted not found between its markers"; exit 2; }
# shellcheck disable=SC1091
source "$WORK/paging.sh"
demand_paging() { # demand_paging <n> <effective> <want> <why>
  local got
  got=$(page_exhausted "$1" "$2")
  if [ "$got" != "$3" ]; then
    echo "SELFTEST FAILED: page_exhausted($1, '$2') said '$got', demanded '$3' - $4"
    exit 1
  fi
}
# THE REGRESSION. The source caps pages at 200 however many are requested. Before this fix the
# comparison was against PAGE_LIMIT (1000), so a full 200-record first page read as "exhausted"
# and the pass ran on 200 of ~92,054 records. A full page must NEVER end the fetch.
demand_paging 200 ""    no  "the FIRST page can never be the end, whatever size the source serves"
demand_paging 200 200   no  "a full page at the source's real size is not exhaustion"
demand_paging 1000 1000 no  "a full page at the requested size is not exhaustion either"
demand_paging 199 200   yes "a genuinely short page IS the end"
demand_paging 1   200   yes "one straggling record is the end"
demand_paging 0   200   yes "an empty page is the end"
demand_paging 0   ""    yes "an empty first page is the end, with no size learned yet"

# -- where the next page starts, and a whole walk with no holes in it ---------------------------
# Extracted verbatim between its markers, same no-drift rule as everything above.
sed -n '/# RECLASSIFY-OFFSET-BEGIN/,/# RECLASSIFY-OFFSET-END/p' "$SCRIPT" > "$WORK/offset.sh"
grep -q 'next_offset()' "$WORK/offset.sh" || {
  echo "SELFTEST CANNOT OBSERVE: next_offset not found between its markers"; exit 2; }
# shellcheck disable=SC1091
source "$WORK/offset.sh"
demand_offset() { # demand_offset <cur> <got> <want> <why>
  local got
  got=$(next_offset "$1" "$2")
  if [ "$got" != "$3" ]; then
    echo "SELFTEST FAILED: next_offset($1, $2) said '$got', demanded '$3' - $4"
    exit 1
  fi
}
# THE REGRESSION. The offset used to be page*PAGE_LIMIT, so after a 200-record first page it
# jumped to 1000 and records 200-999 were never requested. It must advance by what ARRIVED.
demand_offset 0   200 200 "after a 200-record page the next one starts at 200, NOT at the 1000 requested"
demand_offset 200 200 400 "and keeps advancing by what the source actually served"
demand_offset 400 137 537 "a short page still advances by exactly what arrived"
demand_offset 0   0   0   "an empty page advances nothing"

# The walk: a corpus served 200 at a time must be tiled exactly once, with no gap and no repeat.
walk_covers_corpus() { # walk_covers_corpus <corpus> <page_size> -> "<pages>:<collected>:<offsets>"
  local corpus="$1" size="$2" off=0 got collected=0 pages=0 seen=""
  while [ "$off" -lt "$corpus" ]; do
    got=$(( corpus - off )); [ "$got" -gt "$size" ] && got="$size"
    seen="$seen $off"
    collected=$(( collected + got ))
    off=$(next_offset "$off" "$got")
    pages=$(( pages + 1 ))
    # Runaway guard only. It MUST stay above the real corpus walk, which is 1,045 pages at the
    # measured 208,889 records. I have now set this too low TWICE: first at 100, then at 1000,
    # each time pinned to a corpus size that had already been outgrown. 5000 is far enough ahead
    # that growth cannot quietly make the case that matters unprovable, and it still stops a
    # genuine runaway.
    [ "$pages" -gt 5000 ] && break
  done
  echo "$pages:$collected:$seen"
}
walk=$(walk_covers_corpus 450 200)
if [ "$walk" != "3:450: 0 200 400" ]; then
  echo "SELFTEST FAILED: a 450-record corpus served 200 at a time must be walked as 3 pages"
  echo "  collecting all 450 records at offsets 0 200 400; got '$walk'"
  exit 1
fi
# The size the real index actually is, MEASURED on 2026-09-05 by a dry run that exhausted the
# source after 208,889 records. The number this case used to carry, 92,054, was from 2026-08-12
# and the index has more than doubled since; a walk test pinned to a stale corpus size stops
# describing the thing it is supposed to protect.
walk=$(walk_covers_corpus 208889 200)
if [ "${walk%%:*}" != "1045" ] || [ "$(echo "$walk" | cut -d: -f2)" != "208889" ]; then
  echo "SELFTEST FAILED: 208,889 records at 200 a page must be 1045 pages collecting 208889;"
  echo "  got pages=${walk%%:*} collected=$(echo "$walk" | cut -d: -f2) (offsets omitted, there are ~1000)"
  exit 1
fi
# -- the write boundary: a dry run must never reach the database -------------------------------
sed -n '/# RECLASSIFY-APPLY-BEGIN/,/# RECLASSIFY-APPLY-END/p' "$SCRIPT" > "$WORK/apply.sh"
grep -q 'apply_verdict()' "$WORK/apply.sh" || {
  echo "SELFTEST CANNOT OBSERVE: apply_verdict not found between its markers"; exit 2; }
# shellcheck disable=SC1091
source "$WORK/apply.sh"
demand_apply() { # demand_apply <dry> <want> <why>
  local got
  got=$(apply_verdict "$1")
  if [ "$got" != "$2" ]; then
    echo "SELFTEST FAILED: apply_verdict('$1') said '$got', demanded '$2' - $3"
    exit 1
  fi
}
# The normal invocation must be completely unchanged: the systemd unit passes no environment,
# so the default lands here as "0" and MUST still write.
demand_apply 0    apply  "the default, and the systemd unit path: a real run still applies"
demand_apply ""   apply  "an explicitly empty value is the default, not a dry run"
demand_apply 1    report "the documented dry-run switch"
# FAIL-SAFE DIRECTION. Anything that is not plainly off must REPORT, never write. A typo in the
# environment of a script that rewrites 92,000 rows has to fall on the harmless side.
demand_apply yes   report "a truthy word is not a licence to write"
demand_apply true  report "nor is true"
demand_apply 2     report "nor is any other number"
demand_apply " 0 " report "nor is a padded zero, which is not the string 0"
# -- the unit's timeout must outlast the script's own page cap ---------------------------------
# On 2026-09-05 the FIRST correct pass this unit ever attempted was killed by systemd at minute 30,
# still fetching, because TimeoutStartSec had been sized to a corpus the index had since doubled.
# A timeout is a SIGTERM that names nothing; MAX_PAGES is an exit 5 that names itself. So the
# timeout must be able to outlast the cap, read from BOTH files so neither can drift alone, and
# it must stay inside a day so it cannot overlap the next fire.
UNIT="$HERE/server/covex-reclassify.service"
[ -f "$UNIT" ] || { echo "SELFTEST CANNOT OBSERVE: $UNIT missing"; exit 2; }
TO=$(sed -n 's/^TimeoutStartSec=\([0-9][0-9]*\)$/\1/p' "$UNIT" | head -1)
CAP=$(sed -n 's/^MAX_PAGES="\${MAX_PAGES:-\([0-9][0-9]*\)}"$/\1/p' "$SCRIPT" | head -1)
THR=$(sed -n 's/^THROTTLE_SECS="\${THROTTLE_SECS:-\([0-9.][0-9.]*\)}"$/\1/p' "$SCRIPT" | head -1)
[ -n "$TO" ] && [ -n "$CAP" ] && [ -n "$THR" ] || {
  echo "SELFTEST CANNOT OBSERVE: could not read TimeoutStartSec=$TO MAX_PAGES=$CAP THROTTLE_SECS=$THR"; exit 2; }
FLOOR=$("$PY_BIN" -c "import math,sys; print(math.ceil($CAP*$THR))")
if [ "$TO" -lt "$FLOOR" ]; then
  echo "SELFTEST FAILED: TimeoutStartSec=$TO is below the page cap's deterministic floor of ${FLOOR}s"
  echo "  (MAX_PAGES=$CAP x THROTTLE_SECS=$THR). systemd would kill a run the cap would have allowed,"
  echo "  silently, as it did on 2026-09-05. Raise the timeout or lower the cap; never let the SIGTERM win."
  exit 1
fi
if [ "$TO" -ge 86400 ]; then
  echo "SELFTEST FAILED: TimeoutStartSec=$TO is a day or more; a daily timer could fire into a still-running pass"
  exit 1
fi

echo "reclassify-covenants selftest: mapping proven on 10 fixture records (6 classified, 2 opaque, 2 dropped); mutation caught; retraction verdict proven on 6 edges; paging proven on 7 cases including the full-page regression; offset advance proven on 4 cases plus two whole-walk simulations that demand every record be reached exactly once; the write boundary proven on 7 cases, fail-safe direction included"
