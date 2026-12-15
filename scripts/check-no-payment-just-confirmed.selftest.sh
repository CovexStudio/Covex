#!/usr/bin/env bash
# Selftest for scripts/check-no-payment-just-confirmed.sh. Runs FIRST, immediately before the gate
# it proves, matching the convention used by the other .selftest.sh files here.
#
# WHY THIS EXISTS. This gate had no selftest and was grading nothing on every land. With no base
# argument it read `git diff --cached`, fell back to `git diff`, and on a CLEAN tree both are empty,
# so it printed "OK: no new 'payment_just_confirmed' uses introduced" having inspected zero lines.
# scripts/ci-local.sh called it with NO base at all, and the full gate runs it on a freshly merged
# main with a clean tree. Measured 2026-09-11: a real sessionStorage write of the banned key was
# committed into the tree and this gate still passed. It guards a money-honesty rule, so a silent
# pass here is worse than most.
#
# The key is assembled from fragments below so THIS FILE does not itself trip the gate it proves.
set -uo pipefail

GATE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/check-no-payment-just-confirmed.sh"
[ -f "$GATE" ] || { echo "CANNOT VERIFY: gate not found beside this selftest: $GATE"; exit 2; }

KEY="payment_just""_confirmed"

pass=0
fail=0
note() {
  if [ "$2" = "$3" ]; then
    pass=$((pass + 1)); printf 'ok   [%s]: exit %s as demanded %s\n' "$1" "$3" "${4:-}"
  else
    fail=$((fail + 1)); printf 'SELFTEST FAIL: [%s]: expected exit %s, got %s %s\n' "$1" "$2" "$3" "${4:-}"
  fi
}

TMP=$(mktemp -d) || { echo "CANNOT VERIFY: no temp dir"; exit 2; }
cleanup() { rm -rf "$TMP"; }
trap cleanup EXIT

git init -q "$TMP/repo" 2>/dev/null || { echo "CANNOT VERIFY: git init failed"; exit 2; }
cd "$TMP/repo" || exit 2
git config user.name  "CovexStudio selftest"
git config user.email "selftest@example.invalid"
git config commit.gpgsign false

run_gate() { ( cd "$TMP/repo" && bash "$GATE" "$@" >"$TMP/out" 2>&1; echo $? ); }

# --- seed: two commits, so the graded commit HAS a parent. A legacy use lands in the earlier one
# and must never be reported: this gate is forward-only by design.
printf 'const legacy = sessionStorage.getItem("%s");\n' "$KEY" > legacy.js
git add legacy.js
git commit -q -m "seed: a legacy use, grandfathered"

printf 'const clean = 1;\n' > app.js
git add app.js
git commit -q -m "seed: a clean commit on top"

rc=$(run_gate); note "clean commit, legacy use in history" 0 "$rc" "(forward-only holds)"
grep -q 'legacy' "$TMP/out" && { fail=$((fail + 1)); echo "SELFTEST FAIL: reported a grandfathered use; this gate must be forward-only"; }

# --- a pass must name its scope, or a reader cannot tell it from an empty read ------------------
if grep -q 'graded' "$TMP/out"; then
  pass=$((pass + 1)); echo "ok   [a pass names its scope]: $(grep -o 'graded [^)]*)' "$TMP/out" | head -1)"
else
  fail=$((fail + 1)); echo "SELFTEST FAIL: the pass line does not say what it graded"
fi

# --- THE REGRESSION THIS FILE EXISTS FOR: a violation committed on a clean tree --------------
printf 'sessionStorage.setItem("%s", "1");\n' "$KEY" >> app.js
git add app.js
git commit -q -m "plant a write of the banned key"
rc=$(run_gate); note "banned write in the last commit, clean tree" 1 "$rc"
grep -q 'FAIL: this change ADDS' "$TMP/out" || { fail=$((fail + 1)); echo "SELFTEST FAIL: red, but without naming the rule"; }
git reset -q --hard HEAD~1

# --- the read form is equally banned -----------------------------------------------------------
printf 'const x = localStorage.getItem("%s");\n' "$KEY" >> app.js
git add app.js
git commit -q -m "plant a read of the banned key"
rc=$(run_gate); note "banned read in the last commit, clean tree" 1 "$rc"
git reset -q --hard HEAD~1

# --- staged and unstaged paths still work (the pre-commit use) ---------------------------------
printf 'sessionStorage.removeItem("%s");\n' "$KEY" >> app.js
git add app.js
rc=$(run_gate); note "banned use staged, not committed" 1 "$rc"
git reset -q --hard HEAD

printf 'sessionStorage.setItem("%s", "1");\n' "$KEY" >> app.js
rc=$(run_gate); note "banned use unstaged in the working tree" 1 "$rc"
git checkout -q -- app.js

# --- explicit base range -------------------------------------------------------------------------
BASE=$(git rev-parse HEAD)
printf 'sessionStorage.setItem("%s", "1");\n' "$KEY" >> app.js
git add app.js
git commit -q -m "plant for the range check"
rc=$(run_gate "$BASE"); note "banned use inside an explicit base range" 1 "$rc"
git reset -q --hard "$BASE"

# --- prose must NOT trip it: this repo's own docs discuss the removed key by name ---------------
printf 'The dead %s marker was removed in August.\n' "$KEY" > NOTES.md
git add NOTES.md
git commit -q -m "prose mention of the removed key"
rc=$(run_gate); note "prose mention, not a storage call" 0 "$rc" "(no false positive on docs)"
git reset -q --hard HEAD~1

# --- nothing to grade must be CANNOT VERIFY, never a pass ---------------------------------------
git init -q "$TMP/orphan"
( cd "$TMP/orphan" && git config user.name "CovexStudio selftest" && git config user.email "selftest@example.invalid" \
  && printf 'only\n' > a.js && git add a.js && git commit -q -m "root commit" ) 2>/dev/null
rc=$( cd "$TMP/orphan" && bash "$GATE" >"$TMP/out2" 2>&1; echo $? )
note "root commit, nothing to diff" 2 "$rc" "(rule 7: could not observe is not a pass)"
grep -q 'CANNOT VERIFY' "$TMP/out2" || { fail=$((fail + 1)); echo "SELFTEST FAIL: exited 2 without saying CANNOT VERIFY"; }

echo ""
echo "passed=$pass failed=$fail"
if [ "$fail" -ne 0 ]; then
  echo "check-no-payment-just-confirmed selftest FAIL"
  exit 1
fi
echo "check-no-payment-just-confirmed selftest PASS: red on every planted use, green on prose, refuses to pass on an empty diff."
exit 0
