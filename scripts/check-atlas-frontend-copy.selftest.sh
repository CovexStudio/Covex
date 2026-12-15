#!/usr/bin/env bash
# Selftest for check-atlas-frontend-copy.sh: watch every refusal path go red before trusting a
# green run (AGENTS.md rule 6 - a gate never seen red proves nothing, and a gate nobody has seen
# red is decoration).
#
#   red 1 (exit 1): ONE CHARACTER is changed in the frontend copy      -> DRIFT
#   red 2 (exit 1): ONE CHARACTER is changed in the core projection    -> DRIFT
#   red 3 (exit 1): a registry name is typed on a rendering surface    -> transcribed row
#   red 4 (exit 2): the frontend copy is missing                       -> CANNOT VERIFY
#   red 5 (exit 2): the Atlas source is missing                        -> CANNOT VERIFY
#   red 6 (exit 2): the generator cannot see its source tree           -> CANNOT VERIFY
#   green:          the real tree passes.
#
# The planted registry name in red 3 is READ OUT OF THE ATLAS, never typed here, so this file
# stays clean under the same scan it is proving.
set -u
HERE="$(cd "$(dirname "$0")/.." && pwd)"
GATE="$HERE/scripts/check-atlas-frontend-copy.sh"
SOURCE="$HERE/docs/covenant-lab/covenant-atlas.json"
COPY="$HERE/frontend/src/generated/covenant-atlas.json"
CORE="$HERE/frontend/src/generated/covenant-atlas.core.json"
GEN="$HERE/frontend/scripts/generate-atlas-data.mjs"
PAGE="$HERE/frontend/src/pages/Atlas.jsx"
LIB="$HERE/frontend/src/lib/atlas.js"

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
fail() { echo "SELFTEST FAIL: $1"; exit 1; }

for f in "$GATE" "$SOURCE" "$COPY" "$CORE" "$GEN" "$PAGE" "$LIB"; do
  [ -f "$f" ] || fail "missing input, nothing can be graded: $f"
done

# Paths handed to node must be visible to node (a POSIX mktemp path is not, on Windows).
NTMP="$TMP"
if command -v cygpath >/dev/null 2>&1; then NTMP="$(cygpath -m "$TMP")"; fi

# -- red 1: one character changed in the frontend copy -------------------------------------------
# The smallest possible hand edit: a single character inside the committed copy. Promise 1
# compares the copy with the Atlas source directly, so this has to be named as DRIFT.
node "$HERE/scripts/atlas-selftest-mutate.mjs" one-char "$SOURCE" "$NTMP/edited-copy.json" \
  || fail "could not build the one-character-edited copy"
cmp -s "$SOURCE" "$TMP/edited-copy.json" && fail "the one-character mutation did not change the file"
out=$(bash "$GATE" --copy "$TMP/edited-copy.json" 2>&1)
rc=$?
[ "$rc" -eq 1 ] || fail "one-character edit in the copy: expected exit 1, got $rc ($out)"
echo "$out" | grep -q "DRIFT" || fail "one-character edit in the copy: refusal must name DRIFT"
echo "ok   [one character changed in the frontend copy]: red, exit 1, named as drift"

# -- red 2: one character changed in the core projection -----------------------------------------
# Promise 1 passes here (the byte copy is untouched); only the regeneration comparison can catch
# this one, which is what proves that half of the gate is alive.
node "$HERE/scripts/atlas-selftest-mutate.mjs" one-char "$CORE" "$NTMP/edited-core.json" \
  || fail "could not build the one-character-edited core"
cmp -s "$CORE" "$TMP/edited-core.json" && fail "the one-character mutation did not change the core file"
out=$(bash "$GATE" --core "$TMP/edited-core.json" 2>&1)
rc=$?
[ "$rc" -eq 1 ] || fail "one-character edit in the core: expected exit 1, got $rc ($out)"
echo "$out" | grep -q "DRIFT" || fail "one-character edit in the core: refusal must name DRIFT"
echo "ok   [one character changed in the core projection]: red, exit 1, named as drift"

# -- red 3: a registry name typed on a rendering surface -----------------------------------------
# The name is lifted out of the Atlas, so this file never carries one. The planted line is inert
# (a comment) and every byte-comparison still passes, so ONLY the surface scan can catch it.
cp "$PAGE" "$TMP/page-planted.jsx" || fail "could not copy the page"
node "$HERE/scripts/atlas-selftest-mutate.mjs" plant-name "$SOURCE" "$NTMP/page-planted.jsx" \
  || fail "could not plant a registry name on the page copy"
out=$(bash "$GATE" --surface "$TMP/page-planted.jsx" --surface "$LIB" --surface "$GEN" 2>&1)
rc=$?
[ "$rc" -eq 1 ] || fail "planted registry name: expected exit 1, got $rc ($out)"
echo "$out" | grep -q "transcribed registry names" || fail "planted registry name: refusal must name the surface scan"
echo "ok   [registry name typed on a rendering surface]: red, exit 1, caught by the surface scan"

# -- red 4: the frontend copy is missing ---------------------------------------------------------
out=$(bash "$GATE" --copy "$TMP/not-there.json" 2>&1)
rc=$?
[ "$rc" -eq 2 ] || fail "missing copy: expected exit 2, got $rc ($out)"
echo "$out" | grep -q "CANNOT VERIFY" || fail "missing copy: refusal must say CANNOT VERIFY"
echo "ok   [frontend copy missing]: red, exit 2, cannot verify"

# -- red 5: the Atlas source is missing -----------------------------------------------------------
out=$(bash "$GATE" --source "$TMP/no-source.json" 2>&1)
rc=$?
[ "$rc" -eq 2 ] || fail "missing source: expected exit 2, got $rc ($out)"
echo "$out" | grep -q "CANNOT VERIFY" || fail "missing source: refusal must say CANNOT VERIFY"
echo "ok   [Atlas source missing]: red, exit 2, cannot verify"

# -- red 6: the generator cannot see its source tree ----------------------------------------------
mkdir -p "$TMP/empty-root"
out=$(bash "$GATE" --root "$TMP/empty-root" 2>&1)
rc=$?
[ "$rc" -eq 2 ] || fail "empty root: expected exit 2, got $rc ($out)"
echo "$out" | grep -q "CANNOT VERIFY" || fail "empty root: refusal must say CANNOT VERIFY"
echo "ok   [generator cannot see its sources]: red, exit 2, cannot verify"

# -- green: the real tree -------------------------------------------------------------------------
out=$(bash "$GATE" 2>&1)
rc=$?
[ "$rc" -eq 0 ] || fail "real tree: expected exit 0, got $rc ($out)"
echo "$out" | grep -q "byte for byte" || fail "real tree: the pass line is missing"
echo "ok   [real tree]: green"

echo "SELFTEST PASS: six refusal paths seen red, green run byte-matches the Atlas source."
