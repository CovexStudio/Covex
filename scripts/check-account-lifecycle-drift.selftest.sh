#!/usr/bin/env bash
# Selftest for check-account-lifecycle-drift.sh: watch every refusal path go red before
# trusting a green run (the check rule - a gate never seen red proves nothing).
#
# The gate's own paths:
# red 1 (exit 1): one committed row edited, in the JSON and in the markdown -> DRIFT.
# red 2 (exit 1): a fake state added, in the JSON and in the markdown -> DRIFT.
# red 3 (exit 1): each of the five hand-written-row forms planted -> canary scan.
# red 4 (exit 2): the committed table is missing -> CANNOT VERIFY.
# red 5 (exit 2): the committed markdown twin is missing -> CANNOT VERIFY.
# red 6 (exit 2): the gate pointed at an empty root -> CANNOT VERIFY.
# red 7 (exit 1): the generator fails outright -> gate exit 1.
# red 8 (exit 2): a flag given without a value -> CANNOT VERIFY.
# red 9 (exit 2): an unknown argument -> CANNOT VERIFY.
# red 10 (exit 2): the generator file is missing -> CANNOT VERIFY.
# red 11 (exit 1): the canary count moved down -> the ratchet.
# red 12 (exit 1): the canary count moved up -> the ratchet.
# NOT watched here, and named so nobody reads this list as the gate's whole set: node absent,
# a path conversion returning empty, the generator exiting 0 without writing both outputs,
# canary extraction failing, and zero canaries extracted. Each needs a broken environment
# rather than a mutated input; the report says which are watched and which are not.
#
# The GENERATOR's own cross-checks, which the gate reports but does not itself perform. An
# exit-1 promise nobody has watched fail is a promise, not a gate:
# red 13 (exit 1): the anchored state-table list disagrees with the derivation's reads.
# red 14 (exit 1): a wire state the client does not recognise.
# red 15 (exit 1): an em or en dash reaches the output.
# red 16 (exit 2): the copy component's line array cannot be derived.
# And three greens that must NOT be red:
# green a: an identifier merely CONTAINING a canary is not a hand-written row.
# green b: a faithful copy of the scanned sources reproduces the committed table.
# green c: the real tree.
#
# Source-mutation cases follow the generator cross-checks: a stale table after a real source
# change, and each anti-vacuity refusal driven from the sources rather than from a mutated
# generator. The summary counts the cases that ran and demands the exact number this file defines.
# Every mutation is derived from the committed table, never typed here, and every mutation is
# applied by node with a hard failure when its target is absent: a mutation that did not
# apply must never be mistaken for a refusal that did not fire.
set -u
HERE="$(cd "$(dirname "$0")/.." && pwd)"
# Node and the gate both get converted paths; the gate's own header says implicit argv
# conversion is not something to lean on, and that applies to this file too.
NHERE="$HERE"
command -v cygpath >/dev/null 2>&1 && NHERE="$(cygpath -m "$HERE")"
GATE="$HERE/scripts/check-account-lifecycle-drift.sh"
GEN="$HERE/scripts/generate-account-lifecycle.mjs"
JSON="$HERE/docs/accounts/account-lifecycle.json"
MD="$HERE/docs/accounts/account-lifecycle.md"
RED=0; GREEN=0
fail() { echo "SELFTEST FAIL: $1"; exit 1; }
# The summary counts itself: a typed total is a number that rots.
note_red() { RED=$((RED + 1)); echo "ok   $*"; }
note_green() { GREEN=$((GREEN + 1)); echo "ok   $*"; }
command -v node >/dev/null 2>&1 || { echo "CANNOT VERIFY: node is not available, so nothing here can be proven"; exit 2; }
[ -f "$JSON" ] || fail "no committed table to mutate; generate and commit it first"
[ -f "$MD" ] || fail "no committed markdown twin to mutate; generate and commit it first"
[ -f "$GEN" ] || fail "no generator to mutate"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
np() { if command -v cygpath >/dev/null 2>&1; then cygpath -m "$1"; else printf '%s' "$1"; fi; }

# read <json path expression> -> value, from the committed table
val() { node -e 'const a=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));const v=eval("a."+process.argv[2]);if(v===undefined||v===null||v==="")process.exit(9);console.log(String(v))' "$(np "$JSON")" "$1"; }
# replace a literal in a file, refusing when the target is absent
mutate() { node -e '
const fs=require("fs"); const s=fs.readFileSync(process.argv[1],"utf8");
if(!s.includes(process.argv[3])) { console.error("target absent: "+process.argv[3]); process.exit(9); }
fs.writeFileSync(process.argv[2], s.split(process.argv[3]).join(process.argv[4]));' "$(np "$1")" "$(np "$2")" "$3" "$4"; }

FIRST_STATE=$(val 'states.rows[0].state') || fail "could not read a state from the committed table"
FIRST_CONST=$(val 'states.rows[0].client_constant') || fail "could not read a client constant"
UNDERSCORE_COL=$(val 'schema[a.scan_anchors.state_tables[0]].columns.map(c=>c.name).find(n=>n.includes("_"))') || fail "could not read an identifier-shaped column"
T0=$(val 'scan_anchors.state_tables[0]') || fail "could not read the first state table"
T1=$(val 'scan_anchors.state_tables[1]') || fail "could not read the second state table"

# -- red 1: one committed row edited ------------------------------------------------------------
mutate "$JSON" "$TMP/edited.json" "\"secs\": $(val 'validity.secs')" "\"secs\": $(( $(val 'validity.secs') + 1 ))" || fail "JSON row mutation did not apply"
out=$(bash "$GATE" --json "$TMP/edited.json" 2>&1); rc=$?
[ "$rc" -eq 1 ] || fail "edited JSON row: expected exit 1, got $rc ($out)"
echo "$out" | grep -q "DRIFT" || fail "edited JSON row: refusal must name DRIFT"
note_red "[edited committed JSON row]: red, exit 1, named as drift"

mutate "$MD" "$TMP/edited.md" "$FIRST_CONST" "${FIRST_CONST}_EDITED" || fail "markdown row mutation did not apply"
out=$(bash "$GATE" --md "$TMP/edited.md" 2>&1); rc=$?
[ "$rc" -eq 1 ] || fail "edited markdown row: expected exit 1, got $rc ($out)"
echo "$out" | grep -q "DRIFT" || fail "edited markdown row: refusal must name DRIFT"
note_red "[edited committed markdown row]: red, exit 1, named as drift"

# -- red 2: a fake state added ------------------------------------------------------------------
node -e '
const fs = require("fs");
const a = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
const row = JSON.parse(JSON.stringify(a.states.rows[0]));
row.state = "figment"; row.client_constant = "TIER_STATE_FIGMENT"; row.backend_variant = "Figment";
a.states.rows.push(row); a.counts.states += 1;
fs.writeFileSync(process.argv[2], JSON.stringify(a, null, 2) + "\n");
' "$(np "$JSON")" "$(np "$TMP/fake.json")" || fail "could not build the fake-state JSON copy"
out=$(bash "$GATE" --json "$TMP/fake.json" 2>&1); rc=$?
[ "$rc" -eq 1 ] || fail "fake JSON state: expected exit 1, got $rc ($out)"
echo "$out" | grep -q "DRIFT" || fail "fake JSON state: refusal must name DRIFT"
note_red "[fake state planted in JSON]: red, exit 1, named as drift"

node -e '
const fs = require("fs");
const lines = fs.readFileSync(process.argv[1], "utf8").split("\n");
const i = lines.findIndex((l) => l.startsWith("| " + process.argv[3] + " |"));
if (i < 0) { console.error("no state row to duplicate"); process.exit(9); }
lines.splice(i + 1, 0, lines[i].replace(process.argv[3], "figment"));
fs.writeFileSync(process.argv[2], lines.join("\n"));
' "$(np "$MD")" "$(np "$TMP/fake.md")" "$FIRST_STATE" || fail "markdown fake-state mutation did not apply"
out=$(bash "$GATE" --md "$TMP/fake.md" 2>&1); rc=$?
[ "$rc" -eq 1 ] || fail "fake markdown state: expected exit 1, got $rc ($out)"
echo "$out" | grep -q "DRIFT" || fail "fake markdown state: refusal must name DRIFT"
note_red "[fake state planted in markdown]: red, exit 1, named as drift"

# -- red 3: every hand-written-row form ----------------------------------------------------------
# Each planted line is inert and the copy still regenerates byte-identically, so ONLY the
# canary source-scan can catch it. All five advertised forms are planted, the object-key form
# with an identifier-shaped name because that is the only shape that form is applied to.
plant_form() {
  local label="$1" line="$2"
  cp "$GEN" "$TMP/gen-form.mjs"
  printf '\n%s\n' "$line" >> "$TMP/gen-form.mjs"
  out=$(bash "$GATE" --generator "$TMP/gen-form.mjs" 2>&1); rc=$?
  [ "$rc" -eq 1 ] || fail "planted $label: expected exit 1, got $rc ($out)"
  echo "$out" | grep -q "hand-written row" || fail "planted $label: refusal must name the hand-written row scan"
note_red "[planted $label]: red, exit 1, caught by the canary scan"
}
plant_form 'double-quoted row'  "const HW1 = [\"${FIRST_STATE}\"];"
plant_form 'single-quoted row'  "const HW2 = ['${FIRST_STATE}'];"
plant_form 'backtick row'       "const HW3 = [\`${FIRST_STATE}\`];"
plant_form 'regex-fragment row' "const HW4 = /${FIRST_STATE}/;"
plant_form 'object-key row'     "const HW5 = { ${UNDERSCORE_COL}: 1, ${FIRST_CONST}: 2 };"

# -- green a: an identifier that merely CONTAINS a canary is not a row --------------------------
cp "$GEN" "$TMP/gen-nearmiss.mjs"
# Both halves must be identifier-shaped, or the case proves nothing: the object-key form is
# applied ONLY to names carrying an underscore or a capital, so a lowercase near-miss would be
# green for the wrong reason.
printf '\nconst NEAR = { zz%s: 1, %sZZ: 2 };\n' "$UNDERSCORE_COL" "$FIRST_CONST" >> "$TMP/gen-nearmiss.mjs"
out=$(bash "$GATE" --generator "$TMP/gen-nearmiss.mjs" 2>&1); rc=$?
[ "$rc" -eq 0 ] || fail "near-miss identifier: expected exit 0, got $rc ($out)"
note_green "[near-miss identifier]: green, an honest name containing a canary is not a row"

# -- red 4 and 5: the committed outputs are missing ----------------------------------------------
out=$(bash "$GATE" --json "$TMP/not-there.json" 2>&1); rc=$?
[ "$rc" -eq 2 ] || fail "missing table: expected exit 2, got $rc ($out)"
echo "$out" | grep -q "committed table missing" || fail "missing table: refusal must name the missing table, not merely say CANNOT VERIFY"
note_red "[table missing]: red, exit 2, cannot verify"

out=$(bash "$GATE" --md "$TMP/not-there.md" 2>&1); rc=$?
[ "$rc" -eq 2 ] || fail "missing markdown: expected exit 2, got $rc ($out)"
echo "$out" | grep -q "markdown twin missing" || fail "missing markdown: refusal must name the twin"
note_red "[markdown twin missing]: red, exit 2, cannot verify"

# -- red 6: the generator cannot see its sources, and the gate says so ---------------------------
mkdir -p "$TMP/empty-root"
node "$GEN" --root "$(np "$TMP/empty-root")" --out-json "$(np "$TMP/never.json")" --out-md "$(np "$TMP/never.md")" >/dev/null 2>&1
rc=$?
[ "$rc" -eq 2 ] || fail "empty root: expected generator exit 2, got $rc"
[ ! -f "$TMP/never.json" ] && [ ! -f "$TMP/never.md" ] || fail "empty root: the generator must emit nothing"
out=$(bash "$GATE" --root "$TMP/empty-root" 2>&1); rc=$?
[ "$rc" -eq 2 ] || fail "gate on empty root: expected exit 2, got $rc ($out)"
echo "$out" | grep -q "the generator refused" || fail "gate on empty root: refusal must say the generator refused"
note_red "[sources missing]: generator red exit 2 emitting nothing, gate red exit 2"

# -- red 7: the generator fails outright ---------------------------------------------------------
{ echo '#!/usr/bin/env node'; echo 'process.exit(1);'; tail -n +2 "$GEN"; } > "$TMP/gen-fails.mjs"
out=$(bash "$GATE" --generator "$TMP/gen-fails.mjs" 2>&1); rc=$?
[ "$rc" -eq 1 ] || fail "failing generator: expected exit 1, got $rc ($out)"
echo "$out" | grep -q "the generator failed" || fail "failing generator: refusal must say the generator failed"
note_red "[generator fails]: red, exit 1, the gate's own failure path"

# -- red 8: a flag without a value ---------------------------------------------------------------
out=$(bash "$GATE" --json 2>&1); rc=$?
[ "$rc" -eq 2 ] || fail "flag without value: expected exit 2, got $rc ($out)"
echo "$out" | grep -q "needs a value" || fail "flag without value: refusal must name the missing value"
note_red "[flag without value]: red, exit 2, cannot verify"

out=$(bash "$GATE" --nonsense value 2>&1); rc=$?
[ "$rc" -eq 2 ] || fail "unknown argument: expected exit 2, got $rc ($out)"
echo "$out" | grep -q "unknown argument" || fail "unknown argument: refusal must name it"
note_red "[unknown argument]: red, exit 2, cannot verify"

out=$(bash "$GATE" --generator "$TMP/no-such-generator.mjs" 2>&1); rc=$?
[ "$rc" -eq 2 ] || fail "missing generator: expected exit 2, got $rc ($out)"
echo "$out" | grep -q "generator missing" || fail "missing generator: refusal must name it"
note_red "[generator missing]: red, exit 2, cannot verify"

# -- the canary ratchet, in both directions ------------------------------------------------------
# The canaries come from the artifact the generator writes, so the count is the only thing
# standing between a generator that reports less and a scan that checks less. Both directions
# are watched, against a copy of the gate driven at the real tree through its own overrides.
ratchet() {
  local label="$1" delta="$2" phrase="$3"
  local want
  want=$(grep -oE '^EXPECTED_CANARIES=[0-9]+' "$GATE" | cut -d= -f2)
  [ -n "$want" ] || fail "$label: the gate carries no expected canary count to mutate"
  mutate "$GATE" "$TMP/gate-ratchet.sh" "EXPECTED_CANARIES=$want" "EXPECTED_CANARIES=$((want + delta))" || fail "$label: mutation did not apply"
  local o r
  o=$(bash "$TMP/gate-ratchet.sh" --root "$HERE" --json "$JSON" --md "$MD" --generator "$GEN" 2>&1); r=$?
  [ "$r" -eq 1 ] || fail "$label: expected exit 1, got $r ($o)"
  echo "$o" | grep -q "$phrase" || fail "$label: refusal must say '$phrase', said: $o"
  note_red "[$label]: red, exit 1, the ratchet fired"
}
ratchet 'canary set appears to have shrunk' 1 'The set SHRANK'
ratchet 'canary set appears to have grown' -1 'The set GREW'

# -- reds 9 to 12: the generator's OWN cross-checks, each watched failing ------------------------
cross_check() {
  local label="$1" find="$2" repl="$3" expect="$4" phrase="$5"
  mutate "$GEN" "$TMP/gen-cross.mjs" "$find" "$repl" || fail "$label: mutation target absent, so this case proves nothing"
  local o r
  o=$(node "$TMP/gen-cross.mjs" --root "$NHERE" --out-json "$(np "$TMP/cross.json")" --out-md "$(np "$TMP/cross.md")" 2>&1); r=$?
  [ "$r" -eq "$expect" ] || fail "$label: expected generator exit $expect, got $r ($o)"
  echo "$o" | grep -q "$phrase" || fail "$label: refusal must say '$phrase', said: $o"
note_red "[$label]: red, generator exit $expect"
}
cross_check 'state-table anchor disagrees with the derivation' \
  "'${T0}', '${T1}'" "'${T0}'" 1 "the status derivation reads"
cross_check 'a wire state the client does not recognise' \
  'wireArms.map((a) => a.state)' "wireArms.map((a) => a.state).concat(['figment'])" 1 "differ"
cross_check 'an em or en dash reaches the output' \
  "const mdText = md.join('\\n') + '\\n';" "const mdText = md.join('\\n') + String.fromCharCode(0x2014) + '\\n';" 1 "em or en dash"
cross_check 'the copy line array cannot be derived' \
  '\s*\.map\(/' '\s*\.mapZZ\(/' 2 "maps no array"

# -- the gate's FIRST promise, watched on real sources -------------------------------------------
# Nothing above moves a scanned SOURCE, so the promise the gate exists for - a stale table after
# the code moves - was the one thing never seen failing, and the generator's anti-vacuity nets
# were only ever driven by mutating the generator itself. A faithful copy of everything the
# generator reads costs about a second, so both are watched here on real source mutations.
mksrc() {
  local dst="$1"
  mkdir -p "$dst/backend" "$dst/frontend" "$dst/scripts" || return 1
  cp -r "$HERE/backend/src" "$HERE/backend/migrations" "$dst/backend/" || return 1
  cp -r "$HERE/frontend/src" "$dst/frontend/" || return 1
  cp "$GATE" "$HERE/scripts/ci-local.sh" "$dst/scripts/" || return 1
}
SRC="$TMP/src-baseline"
mksrc "$SRC" || fail "source harness: could not build a copy of the scanned sources"
out=$(bash "$GATE" --root "$SRC" 2>&1); rc=$?
[ "$rc" -eq 0 ] || fail "source harness: a faithful copy must reproduce the committed table, got $rc ($out)"
note_green "[faithful source copy]: green, so every red below is the mutation and not the harness"

source_case() {
  local label="$1" file="$2" append="$3" expect="$4" phrase="$5"
  local dir="$TMP/src-case-$RED"
  mksrc "$dir" || fail "$label: could not build the source copy"
  [ -f "$dir/$file" ] || fail "$label: $file is not in the copy, so this case would prove nothing"
  printf '\n%s\n' "$append" >> "$dir/$file" || fail "$label: could not apply the source mutation"
  local o r
  o=$(bash "$GATE" --root "$dir" 2>&1); r=$?
  [ "$r" -eq "$expect" ] || fail "$label: expected exit $expect, got $r ($o)"
  echo "$o" | grep -q "$phrase" || fail "$label: refusal must say '$phrase', said: $o"
  note_red "[$label]: red, exit $expect"
  rm -rf "$dir"
}

VCONST=$(val 'validity.constant') || fail "could not read the validity constant name"
VDECL=$(grep -oE "pub const ${VCONST}: i64 = [0-9_]+;" "$SRC/backend/src/db.rs" | head -1)
[ -n "$VDECL" ] || fail "could not find the validity declaration to mutate"
mksrc "$TMP/src-drift" || fail "drift case: could not build the source copy"
mutate "$SRC/backend/src/db.rs" "$TMP/src-drift/backend/src/db.rs" "$VDECL" "pub const ${VCONST}: i64 = 1;" || fail "drift case: mutation did not apply"
out=$(bash "$GATE" --root "$TMP/src-drift" 2>&1); rc=$?
[ "$rc" -eq 1 ] || fail "source moved: expected exit 1, got $rc ($out)"
echo "$out" | grep -q "DRIFT" || fail "source moved: refusal must name DRIFT"
note_red "[a source change with the table left stale]: red, exit 1, named as drift"
rm -rf "$TMP/src-drift"

source_case 'a read this generator cannot classify' 'backend/src/db.rs' \
  'pub fn selftest_probe_read() -> &'"'"'static str { "WITH x AS (SELECT 1) SELECT tier FROM accounts WHERE address = $1" }' \
  2 'does not begin with a form'
source_case 'a state-table write outside the scanned file' 'backend/src/pricing.rs' \
  'pub fn selftest_probe_write() -> &'"'"'static str { "UPDATE accounts SET tier = $1 WHERE address = $2" }' \
  1 'outside'
source_case 'a state-table write outside any function' 'backend/src/db.rs' \
  'pub const SELFTEST_PROBE_SQL: &str = "UPDATE accounts SET tier = $1 WHERE address = $2";' \
  2 'sits outside any function'
source_case 'a CTE that mutates state' 'backend/src/db.rs' \
  'pub fn selftest_probe_cte() { let _ = "WITH x AS (DELETE FROM accounts WHERE address = $1 RETURNING tier) SELECT tier FROM x"; }' \
  2 'has a shape this generator cannot parse'
source_case 'a guarded insert with a missing value' 'backend/src/db.rs' \
  'pub fn selftest_probe_insert() { let _ = "INSERT INTO payments (network, detail) SELECT $1 WHERE NOT EXISTS (SELECT 1 FROM payments WHERE network = $1)"; }' \
  2 'has a shape this generator cannot parse'
MIGRATION='backend/migrations/0031_entitlement_pending_check.sql'
source_case 'validation with no matching check' "$MIGRATION" \
  "alter table app.$T1 validate constraint unknown_probe;" \
  2 'validates unknown CHECK'
source_case 'a second action hidden behind a nested check' "$MIGRATION" \
  "ALTER TABLE app.$T1 ADD CONSTRAINT good_probe CHECK ((true)), ADD COLUMN hidden_probe text;" \
  2 'multi-action ALTER TABLE'
source_case 'duplicate named check' "$MIGRATION" \
  "ALTER TABLE app.$T1 ADD CONSTRAINT double_probe CHECK (true); ALTER TABLE app.$T1 ADD CONSTRAINT double_probe CHECK (false);" \
  2 'malformed or duplicate CHECK'

rm -rf "$SRC"

# -- green: the real tree ------------------------------------------------------------------------
out=$(bash "$GATE" 2>&1); rc=$?
[ "$rc" -eq 0 ] || fail "real tree: expected exit 0, got $rc ($out)"
echo "$out" | grep -q "byte for byte" || fail "real tree: the pass line is missing"
note_green "[real tree]: green"

# EXACT, not a floor: adding a case means changing this number in the same commit, the same
# ratchet the gate applies to its canary count. A number that only has to be met from below
# lets the suite shrink toward it, which is the rot this whole file exists to stop.
EXPECTED_RED=31
EXPECTED_GREEN=3
if [ "$RED" -ne "$EXPECTED_RED" ] || [ "$GREEN" -ne "$EXPECTED_GREEN" ]; then
  echo "SELFTEST FAIL: $RED red and $GREEN green case(s) ran; this file defines $EXPECTED_RED and $EXPECTED_GREEN."
  echo "  If you added or removed a case, set EXPECTED_RED / EXPECTED_GREEN in the same commit."
  exit 1
fi
echo "SELFTEST PASS: $RED planted refusals seen red, $GREEN green cases held, and the green run byte-matches both committed outputs."
