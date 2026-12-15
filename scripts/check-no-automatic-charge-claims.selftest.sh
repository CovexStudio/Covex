#!/usr/bin/env bash
# Selftest for check-no-automatic-charge-claims.mjs: watch it go red before trusting a green run
# (AGENTS.md rule 6 - a gate never seen red proves nothing).
#
# The cases that matter, and why each one is here:
#   red   1: the exact sentence the accounts master prompt names as the failure to prevent,
#            "Subscription active - renews automatically each month". At launch nothing renews by
#            itself: the wallet prompts and the person signs.
#   red   2: a different wording of the same promise, so the gate is not pinned to one sentence.
#   red   3: the claim inside a shipped component rather than prose, because that is where a
#            customer actually reads it.
#   red   4: the claim at the EXACT PATH the renewal prompt component lives at, and
#   red   5: at the exact path of the module that writes its disclosure text. Those two files are
#            the only place in the product where a renewal is described to a customer, so a green
#            run of this gate means nothing unless they are inside its scan. The gate skips
#            anything matching __tests__, .test. or .spec.; these two cases prove the renewal
#            paths are not skipped in the same way, and would go green (and fail this selftest)
#            the day someone excluded them.
#   green 6: the denial this repository ships today. It contains the very words a blocklist
#            would ban, which is why this gate reads meaning rather than keeping a word list.
#   green 7: the honest FORM of the claim, from the same master prompt: a renewal that says the
#            person approves it is exactly what this product does and must stay legal to say.
# Plus the refusals: a tree with no shipped surface cannot be graded, and bad flags are refused.
#
# Every case runs against a scratch tree built here, never against the repository, so a planted
# claim can never be left behind in the working copy.
set -u
HERE="$(cd "$(dirname "$0")/.." && pwd)"
GATE="$HERE/scripts/check-no-automatic-charge-claims.mjs"
RED=0; GREEN=0
fail() { echo "SELFTEST FAIL: $1"; exit 1; }
note_red() { RED=$((RED + 1)); echo "ok   $*"; }
note_green() { GREEN=$((GREEN + 1)); echo "ok   $*"; }
command -v node >/dev/null 2>&1 || { echo "CANNOT VERIFY: node is not available, so nothing here can be proven"; exit 2; }
[ -f "$GATE" ] || fail "the gate is missing: $GATE"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
np() { if command -v cygpath >/dev/null 2>&1; then cygpath -m "$1"; else printf '%s' "$1"; fi; }

# A minimal tree with the shape the gate requires: one shipped component and one prose file.
# The two renewal directories are created empty so a case can plant a claim at the exact path
# the real prompt and its disclosure module occupy; nothing is written there by default.
mkroot() {
  local d="$1"
  mkdir -p "$d/frontend/src/pages" "$d/frontend/src/components" \
    "$d/frontend/src/lib/renewalPrompt" "$d/docs" || return 1
  printf 'export default function Page() {\n  return <p>Every build feature is free on every tier.</p>;\n}\n' \
    > "$d/frontend/src/pages/Page.jsx" || return 1
  printf '# Notes\n\nThe covenant primitives are enforced by consensus.\n' > "$d/docs/notes.md" || return 1
}

run_case() {
  local label="$1" file="$2" body="$3" expect="$4" phrase="$5"
  local d="$TMP/case-$((RED + GREEN))"
  mkroot "$d" || fail "$label: could not build the scratch tree"
  printf '%s\n' "$body" >> "$d/$file" || fail "$label: could not plant the claim"
  local o r
  o=$(node "$GATE" --root "$(np "$d")" 2>&1); r=$?
  [ "$r" -eq "$expect" ] || fail "$label: expected exit $expect, got $r
$o"
  if [ -n "$phrase" ]; then
    echo "$o" | grep -q "$phrase" || fail "$label: output must contain '$phrase', got:
$o"
  fi
  if [ "$expect" -eq 0 ]; then note_green "[$label]: green"; else note_red "[$label]: red, exit $expect"; fi
  rm -rf "$d"
}

# -- red 1: the master prompt's own failure sentence ---------------------------------------------
run_case 'the sentence the phase exists to prevent' 'docs/notes.md' \
  'Subscription active - renews automatically each month.' \
  1 'a charge happens by itself'

# -- red 2: the same promise, worded differently --------------------------------------------------
run_case 'a different wording of the same promise' 'docs/notes.md' \
  'Your saved payment method is charged automatically every month.' \
  1 'a charge happens by itself'

# -- red 3: the claim where a customer actually reads it ------------------------------------------
run_case 'the claim inside a shipped component' 'frontend/src/pages/Page.jsx' \
  '// The plan will auto-renew monthly.' \
  1 'a charge happens by itself'

# -- red 4 and 5: the claim at the two paths the renewal copy really lives at ----------------------
# These are the files a customer reads a renewal in. If either ever fell outside the scan, the
# gate would report OK over the one surface it exists for, which is the failure shape AGENTS.md
# rule 6(a) records: a green gate reading a set that could not contain a violation.
run_case 'the claim at the renewal prompt path' 'frontend/src/components/RenewalPrompt.jsx' \
  '// Your tier renews automatically each month.' \
  1 'a charge happens by itself'

run_case 'the claim at the renewal disclosure path' 'frontend/src/lib/renewalPrompt/disclosure.js' \
  "export const BAD = 'Your saved card is charged automatically when the window ends.';" \
  1 'a charge happens by itself'

# -- green 6: the denial this repository ships ----------------------------------------------------
run_case 'the denial shipped today' 'docs/notes.md' \
  'Nothing recurs and nothing auto-charges; the benefits simply lapse.' \
  0 'either a denial or naming'

# -- green 7: the honest form of the claim --------------------------------------------------------
run_case 'a renewal that names the person who approves it' 'docs/notes.md' \
  'Renews monthly - you approve each payment in your own wallet.' \
  0 'either a denial or naming'

# -- refusals --------------------------------------------------------------------------------------
mkdir -p "$TMP/empty"
out=$(node "$GATE" --root "$(np "$TMP/empty")" 2>&1); rc=$?
[ "$rc" -eq 2 ] || fail "empty tree: expected exit 2, got $rc ($out)"
echo "$out" | grep -q "CANNOT VERIFY" || fail "empty tree: refusal must say CANNOT VERIFY"
note_red "[no shipped surface to scan]: red, exit 2, cannot verify"

out=$(node "$GATE" --root 2>&1); rc=$?
[ "$rc" -eq 2 ] || fail "flag without value: expected exit 2, got $rc ($out)"
echo "$out" | grep -q "needs a value" || fail "flag without value: refusal must name the missing value"
note_red "[flag without value]: red, exit 2, cannot verify"

out=$(node "$GATE" --nonsense x 2>&1); rc=$?
[ "$rc" -eq 2 ] || fail "unknown argument: expected exit 2, got $rc ($out)"
echo "$out" | grep -q "unknown argument" || fail "unknown argument: refusal must name it"
note_red "[unknown argument]: red, exit 2, cannot verify"

# -- green: the real tree ---------------------------------------------------------------------------
out=$(node "$GATE" 2>&1); rc=$?
[ "$rc" -eq 0 ] || fail "real tree: expected exit 0, got $rc
$out"
note_green "[real tree]: green"

# EXACT, not a floor: adding a case means changing this number in the same commit, the same
# ratchet the lifecycle and price gates apply to their own counts.
EXPECTED_RED=8
EXPECTED_GREEN=3
if [ "$RED" -ne "$EXPECTED_RED" ] || [ "$GREEN" -ne "$EXPECTED_GREEN" ]; then
  echo "SELFTEST FAIL: $RED red and $GREEN green case(s) ran; this file defines $EXPECTED_RED and $EXPECTED_GREEN."
  echo "  If you added or removed a case, set EXPECTED_RED / EXPECTED_GREEN in the same commit."
  exit 1
fi
echo "SELFTEST PASS: $RED planted claims refused, $GREEN green cases held, including the denial this repository ships and a renewal that names the person who approves it."
