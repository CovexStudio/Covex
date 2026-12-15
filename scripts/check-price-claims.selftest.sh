#!/usr/bin/env bash
# Selftest for check-price-claims.mjs: watch it go red on each rule before trusting a green run
# (AGENTS.md rule 6 - a gate never seen red proves nothing).
#
# The four cases the phase demands, and one green that proves the arithmetic rule is a CALCULATION
# rather than a list of bad numbers:
#   red   1: the retired discount figure stated beside a price pair it does not fit.
#   red   2: a price literal typed into a shipped component.
#   red   3: a DIFFERENT percentage that does not match its own pair. Same rule, different
#            numbers, which is the whole point: nothing in the gate knows either figure.
#   green 4: a pair whose arithmetic is exact stays green.
# Plus the refusals: a tree with no shipped surface cannot be graded, and a bad flag is refused.
#
# Every case runs against a scratch tree built here, never against the repository, so a planted
# claim can never be left behind in the working copy.
set -u
HERE="$(cd "$(dirname "$0")/.." && pwd)"
GATE="$HERE/scripts/check-price-claims.mjs"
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
mkroot() {
  local d="$1"
  mkdir -p "$d/frontend/src/pages" "$d/docs" || return 1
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

# -- red 1: the retired figure, in prose, beside a pair it does not fit -------------------------
# 67 percent off 50 is 16.50, not 20. The gate is told none of those numbers; it divides.
run_case 'the retired discount figure beside a price pair' 'docs/notes.md' \
  'The subscription is EUR 20 per month, which is 67 percent off the EUR 50 list price.' \
  1 'is EUR 16.50'

# -- red 2: a price literal in a shipped component ----------------------------------------------
run_case 'a price literal typed into a shipped component' 'frontend/src/pages/Page.jsx' \
  '// The PRO tier price is 20 EUR per month.' \
  1 'render it from the priced API'

# -- red 3: a different percentage that does not match its own pair ------------------------------
# Nothing in the gate knows about 30 either. Same computation, different figures.
run_case 'a percentage that does not match its own pair' 'docs/notes.md' \
  'Launch pricing: 30 percent off EUR 80 brings the price to EUR 12 per month.' \
  1 'is EUR 56.00'

# -- green 4: a pair whose arithmetic is exact ---------------------------------------------------
run_case 'a correct pair' 'docs/notes.md' \
  'The subscription is EUR 20 per month, which is 60 percent off the EUR 50 list price.' \
  0 'computed and consistent'

# -- refusals ------------------------------------------------------------------------------------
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

# -- green: the real tree -------------------------------------------------------------------------
out=$(node "$GATE" 2>&1); rc=$?
[ "$rc" -eq 0 ] || fail "real tree: expected exit 0, got $rc
$out"
note_green "[real tree]: green"

# EXACT, not a floor: adding a case means changing this number in the same commit, the same
# ratchet the lifecycle gate applies to its canary count.
EXPECTED_RED=6
EXPECTED_GREEN=2
if [ "$RED" -ne "$EXPECTED_RED" ] || [ "$GREEN" -ne "$EXPECTED_GREEN" ]; then
  echo "SELFTEST FAIL: $RED red and $GREEN green case(s) ran; this file defines $EXPECTED_RED and $EXPECTED_GREEN."
  echo "  If you added or removed a case, set EXPECTED_RED / EXPECTED_GREEN in the same commit."
  exit 1
fi
echo "SELFTEST PASS: $RED planted claims refused, $GREEN green cases held, and the arithmetic rule was proven on two different percentages neither of which this gate knows."
