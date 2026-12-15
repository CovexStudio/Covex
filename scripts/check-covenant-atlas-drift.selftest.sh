#!/usr/bin/env bash
# Selftest for check-covenant-atlas-drift.sh: watch every refusal path go red before trusting
# a green run (AGENTS.md rule 6 - a gate never seen red proves nothing).
#
#   red 1 (exit 1): one committed row is edited          -> DRIFT, named as drift.
#   red 2 (exit 1): a fake kind is added to a scratch copy -> DRIFT.
#   red 3 (exit 1): a literal row table is planted in the generator -> hand-written row scan.
#   red 4 (exit 2): the committed Atlas is missing       -> CANNOT VERIFY, never a pass.
#   red 5 (exit 2): the generator cannot see its sources -> CANNOT VERIFY, nothing emitted.
#   green:          the real tree passes.
set -u
HERE="$(cd "$(dirname "$0")/.." && pwd)"
GATE="$HERE/scripts/check-covenant-atlas-drift.sh"
GEN="$HERE/scripts/generate-covenant-atlas.mjs"
ATLAS="$HERE/docs/covenant-lab/covenant-atlas.json"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
fail() { echo "SELFTEST FAIL: $1"; exit 1; }
[ -f "$ATLAS" ] || fail "no committed Atlas to mutate; generate and commit it first"

# Paths handed to node must be visible to node (POSIX mktemp paths are not, on Windows).
NTMP="$TMP"
command -v cygpath >/dev/null 2>&1 && NTMP="$(cygpath -m "$TMP")"

# -- red 1: edit one committed row -------------------------------------------------------------
# Flip a single opcode byte value in a copy. The regeneration cannot reproduce the edit, so
# the gate must report DRIFT with exit 1.
node -e '
const fs = require("fs");
const a = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
a.opcodes.table[0].byte = 999;
fs.writeFileSync(process.argv[2], JSON.stringify(a, null, 2) + "\n");
' "$ATLAS" "$NTMP/edited-row.json" || fail "could not build the edited-row copy"
out=$(bash "$GATE" --atlas "$TMP/edited-row.json" 2>&1)
rc=$?
[ "$rc" -eq 1 ] || fail "edited row: expected exit 1, got $rc ($out)"
echo "$out" | grep -q "DRIFT" || fail "edited row: refusal must name DRIFT"
echo "ok   [edited committed row]: red, exit 1, named as drift"

# -- red 2: add a fake kind to a scratch copy --------------------------------------------------
node -e '
const fs = require("fs");
const a = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
a.kind_roster.kinds.push({ id: "figment", variant: "Figment", label: "Planted fake kind",
  params: [], branches: [], status: { decompile_recognized: true } });
a.kind_roster.count += 1;
fs.writeFileSync(process.argv[2], JSON.stringify(a, null, 2) + "\n");
' "$ATLAS" "$NTMP/fake-kind.json" || fail "could not build the fake-kind copy"
out=$(bash "$GATE" --atlas "$TMP/fake-kind.json" 2>&1)
rc=$?
[ "$rc" -eq 1 ] || fail "fake kind: expected exit 1, got $rc ($out)"
echo "$out" | grep -q "DRIFT" || fail "fake kind: refusal must name DRIFT"
echo "ok   [fake kind planted]: red, exit 1, named as drift"

# -- red 3: plant a hand-written row table in the generator ------------------------------------
# The planted line is inert (never executed) and the copy still regenerates byte-identically,
# so ONLY the canary source-scan can catch it. This proves the scan is alive.
cp "$GEN" "$TMP/gen-planted.mjs"
printf '\nconst HAND_WRITTEN_ROWS = ["singlesig", "OpCheckSig"];\n' >> "$TMP/gen-planted.mjs"
out=$(bash "$GATE" --generator "$TMP/gen-planted.mjs" 2>&1)
rc=$?
[ "$rc" -eq 1 ] || fail "planted table: expected exit 1, got $rc ($out)"
echo "$out" | grep -q "hand-written row" || fail "planted table: refusal must name the hand-written row scan"
echo "ok   [hand-written row planted]: red, exit 1, caught by the canary scan"

# -- red 4: the committed Atlas is missing -----------------------------------------------------
out=$(bash "$GATE" --atlas "$TMP/not-there.json" 2>&1)
rc=$?
[ "$rc" -eq 2 ] || fail "missing atlas: expected exit 2, got $rc ($out)"
echo "$out" | grep -q "CANNOT VERIFY" || fail "missing atlas: refusal must say CANNOT VERIFY"
echo "ok   [atlas missing]: red, exit 2, cannot verify"

# -- red 5: the generator cannot see its sources -----------------------------------------------
mkdir -p "$TMP/empty-root"
node "$GEN" --root "$NTMP/empty-root" --out "$NTMP/never-written.json" >/dev/null 2>&1
rc=$?
[ "$rc" -eq 2 ] || fail "empty root: expected generator exit 2, got $rc"
[ ! -f "$TMP/never-written.json" ] || fail "empty root: the generator must not emit an Atlas built from nothing"
echo "ok   [sources missing]: generator red, exit 2, nothing emitted"

# -- green: the real tree ----------------------------------------------------------------------
out=$(bash "$GATE" 2>&1)
rc=$?
[ "$rc" -eq 0 ] || fail "real tree: expected exit 0, got $rc ($out)"
echo "$out" | grep -q "byte for byte" || fail "real tree: the pass line is missing"
echo "ok   [real tree]: green"

echo "SELFTEST PASS: five refusal paths seen red, green run byte-matches the committed Atlas."
