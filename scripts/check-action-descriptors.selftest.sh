#!/usr/bin/env bash
# Selftest for check-action-descriptors.mjs: watch every refusal path go red before trusting
# a green run (AGENTS.md rule 6 - a gate never seen red proves nothing).
#
#   red 1 (exit 1): an action names a branch the kind does not have  -> fabricated affordance.
#   red 2 (exit 1): an input binds a role no decoded param carries   -> fabricated field.
#   red 3 (exit 1): a descriptor appears for an unknown kind          -> fabricated kind.
#   red 4 (exit 1): an anti-false-positive expectation is flipped to a verified match
#                   -> the gate itself must fail, proving the zero-renderable assertion bites.
#   red 5 (exit 1): a condition_format drifts one character from the Atlas branch condition.
#   red 6 (exit 2): the registry is missing                           -> CANNOT VERIFY.
#   red 7 (exit 1): a prototype-named key (toString) smuggles a payment-destination string
#                   -> both the walker's own-property check and the destination scan bite
#                   (the phase 1 hostile-critic review found the `in`-operator hole this pins).
#   red 8 (exit 1): an action strips its inputs to []                 -> satisfier-derived
#                   completeness refuses a claim button with no fields.
#   red 9 (exit 1): certainty vocabulary lands in an effect string.
#   red 10 (exit 1): a fixture vector names a kind outside the roster -> ungraded junk.
#   red 11 (exit 1): a witness token names a role the kind does not decode.
#   red 12 (exit 1): the witness and the declared inputs disagree (selector dropped).
#   red 13 (exit 1): an unknown witness token appears.
#   green:          the real tree passes.
set -u
HERE="$(cd "$(dirname "$0")/.." && pwd)"
GATE="$HERE/scripts/check-action-descriptors.mjs"
REGISTRY="$HERE/shared/covenant-actions/registry.json"
FIXTURE="$HERE/tests/fixtures/atlas_antifp_vectors.json"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
fail() { echo "SELFTEST FAIL: $1"; exit 1; }
[ -f "$REGISTRY" ] || fail "no committed registry to mutate"

NTMP="$TMP"
command -v cygpath >/dev/null 2>&1 && NTMP="$(cygpath -m "$TMP")"

mutate() { # $1 in-file  $2 out-file  $3 node mutation body (receives parsed doc as d)
  node -e "
const fs = require('fs');
const d = JSON.parse(fs.readFileSync(process.argv[1], 'utf8'));
$3
fs.writeFileSync(process.argv[2], JSON.stringify(d, null, 2) + '\n');
" "$1" "$2" || fail "mutation helper failed"
}

expect_red() { # $1 label  $2 expected-exit  $3 must-mention  $4... gate args
  local label="$1" want="$2" needle="$3"; shift 3
  local out rc
  out=$(node "$GATE" "$@" 2>&1)
  rc=$?
  [ "$rc" -eq "$want" ] || fail "$label: expected exit $want, got $rc ($out)"
  echo "$out" | grep -qi "$needle" || fail "$label: refusal must mention '$needle'"
  echo "ok   [$label]: red, exit $want"
}

# -- red 1: nonexistent branch -----------------------------------------------------------------
mutate "$REGISTRY" "$NTMP/bad-branch.json" \
  "d.singlesig.actions[0].branch = 'figment';"
expect_red "action names a nonexistent branch" 1 "does not exist on kind" --registry "$TMP/bad-branch.json"

# -- red 2: input bound to no param role -------------------------------------------------------
mutate "$REGISTRY" "$NTMP/bad-role.json" \
  "d.hashlock.actions[0].inputs[1].against_role = 'no_such_role';"
expect_red "input bound to no param role" 1 "bound to no decoded param" --registry "$TMP/bad-role.json"

# -- red 3: descriptor for an unknown kind -----------------------------------------------------
mutate "$REGISTRY" "$NTMP/bad-kind.json" \
  "d.figment = { kind: 'figment', actions: [ { branch: 'x', condition_format: 'x', inputs: [], preconditions: [], effect: 'x', simulatable: true } ] };"
expect_red "descriptor for an unknown kind" 1 "not a decompiler roster kind" --registry "$TMP/bad-kind.json"

# -- red 4: flipped anti-false-positive expectation --------------------------------------------
# Flip one vector to claim a verified match. The gate must fail on the flipped vector itself
# (not an anti-false-positive vector) AND on its mapping (a verified match of a registered
# kind renders actions, so the zero-renderable assertion goes red). The scratch copy is the
# revert: the committed fixture never changes.
mutate "$FIXTURE" "$NTMP/flipped.json" \
  "d.vectors[0].expected.matched = true; d.vectors[0].expected.verified = true;"
expect_red "flipped anti-false-positive expectation" 1 "renderable" --fixture "$TMP/flipped.json"

# -- red 5: condition text drifts from the Atlas -----------------------------------------------
mutate "$REGISTRY" "$NTMP/drift-cond.json" \
  "d.timelock.actions[0].condition_format += ' (extra)';"
expect_red "condition_format drifted" 1 "drifted from the decompiler branch condition" --registry "$TMP/drift-cond.json"

# -- red 6: registry missing -------------------------------------------------------------------
expect_red "registry missing" 2 "CANNOT VERIFY" --registry "$TMP/not-there.json"

# -- red 7: prototype-named key smuggling a destination ----------------------------------------
mutate "$REGISTRY" "$NTMP/proto-key.json" \
  "d.singlesig.actions[0].toString = 'route value to kaspa:qqsmuggled0000000000';"
expect_red "prototype-named key with a destination string" 1 "toString" --registry "$TMP/proto-key.json"

# -- red 8: an action with no inputs -----------------------------------------------------------
mutate "$REGISTRY" "$NTMP/no-inputs.json" \
  "d.hashlock.actions[0].inputs = [];"
expect_red "action stripped to zero inputs" 1 "satisfier requires" --registry "$TMP/no-inputs.json"

# -- red 9: certainty vocabulary in an effect --------------------------------------------------
mutate "$REGISTRY" "$NTMP/certainty.json" \
  "d.singlesig.actions[0].effect = 'This spend is guaranteed.';"
expect_red "certainty vocabulary in an effect" 1 "certainty vocabulary" --registry "$TMP/certainty.json"

# -- red 10: fixture vector for a kind outside the roster --------------------------------------
mutate "$FIXTURE" "$NTMP/junk-kind.json" \
  "d.vectors.push({ kind: 'figment', mutation: 'x', mutated_hex: '00', expected: { matched: false, verified: false } });"
expect_red "fixture vector outside the roster" 1 "fixture vector kind" --fixture "$TMP/junk-kind.json"

# -- red 11: a witness token naming an undecoded role ------------------------------------------
mutate "$REGISTRY" "$NTMP/witness-role.json" \
  "d.singlesig.actions[0].witness = 'sig(figment)';"
expect_red "witness token names an undecoded role" 1 "does not name a pubkey-typed role" --registry "$TMP/witness-role.json"

# -- red 12: witness and inputs disagree -------------------------------------------------------
mutate "$REGISTRY" "$NTMP/witness-mismatch.json" \
  "d.htlc.actions[0].witness = 'sig(receiver_pubkey) preimage(hash)';"
expect_red "witness disagrees with the declared inputs" 1 "witness has no selector byte" --registry "$TMP/witness-mismatch.json"

# -- red 13: unknown witness token -------------------------------------------------------------
mutate "$REGISTRY" "$NTMP/witness-token.json" \
  "d.singlesig.actions[0].witness = 'sig(xonly_pubkey) conjure(gold)';"
expect_red "unknown witness token" 1 "unknown witness token" --registry "$TMP/witness-token.json"

# -- green: the real tree ----------------------------------------------------------------------
out=$(node "$GATE" 2>&1)
rc=$?
[ "$rc" -eq 0 ] || fail "real tree: expected exit 0, got $rc ($out)"
echo "$out" | grep -q "pinned to the Atlas branch-for-branch" || fail "real tree: pass line missing"
echo "ok   [real tree]: green"

echo "SELFTEST PASS: thirteen refusal paths seen red, green run pins every descriptor to the Atlas."
