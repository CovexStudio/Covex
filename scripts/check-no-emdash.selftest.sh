#!/usr/bin/env bash
# Selftest for scripts/check-no-emdash.sh. Runs FIRST, immediately before the gate it proves,
# exactly like the other .selftest.sh files in this directory.
#
# WHY THIS EXISTS. Rule 1's gate had no selftest, and it spent an unknown period grading nothing:
# with no base argument it read `git diff --cached`, fell back to `git diff`, and on a CLEAN tree
# both are empty, so it printed "OK: no new em/en dashes introduced" having inspected zero lines.
# That is not a corner case. scripts/ci-local.sh passes no base when HEAD is main, and the full
# gate runs on a freshly merged main with a clean tree, so the rule was graded zero times at the
# one moment it decides whether a merge may ship. A planted em dash in a committed line was not
# caught (measured 2026-09-09).
#
# Every case below plants a specific fault and DEMANDS the stated colour. A gate that cannot go
# red is decoration.
set -uo pipefail

GATE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/check-no-emdash.sh"
[ -f "$GATE" ] || { echo "CANNOT VERIFY: gate not found beside this selftest: $GATE"; exit 2; }

# Assemble the forbidden bytes rather than typing them, so THIS FILE passes the gate it proves.
EM=$(printf '\xe2\x80\x94')
EN=$(printf '\xe2\x80\x93')

pass=0
fail=0
note() { # note <label> <expected-exit> <actual-exit> <extra>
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

# --- seed: one clean commit, and a GRANDFATHERED dash that must never be reported --------------
# The rule is forward-only: roughly 600 legacy occurrences are tolerated, so a gate that scans the
# whole tree instead of the diff would fire here and be useless.
# Two commits, deliberately. The grandfathered dash must land in an EARLIER commit than the one
# being graded, or there is no parent to diff against and the honest answer is exit 2, not a pass.
printf 'legacy line with a grandfathered %s dash\n' "$EM" > legacy.md
git add legacy.md
git commit -q -m "seed: legacy content, including one grandfathered dash"

printf 'a clean first line\n' > clean.md
git add clean.md
git commit -q -m "seed: a clean commit on top of the legacy one"

rc=$(run_gate); note "clean commit, grandfathered dash in history" 0 "$rc" "(forward-only holds)"
grep -q 'legacy' "$TMP/out" && { fail=$((fail + 1)); echo "SELFTEST FAIL: reported a grandfathered line; this gate must be forward-only"; }

# --- the case that was broken: a CLEAN tree must still grade the last commit -------------------
printf 'a second clean line\n' >> clean.md
git add clean.md
git commit -q -m "add a clean line"
rc=$(run_gate)
note "clean tree after a clean commit" 0 "$rc"
if ! grep -q 'graded' "$TMP/out"; then
  fail=$((fail + 1)); echo "SELFTEST FAIL: a pass must SAY what it graded, or nobody can tell a clean check from an empty one"
else
  pass=$((pass + 1)); echo "ok   [a pass names its scope]: $(grep -o 'graded [^)]*)' "$TMP/out" | head -1)"
fi

# --- em dash in a COMMITTED added line, clean tree. This is the one that slipped through. ------
printf 'a new line with an %s in it\n' "$EM" >> clean.md
git add clean.md
git commit -q -m "plant an em dash"
rc=$(run_gate); note "em dash in the last commit, clean tree" 1 "$rc"
grep -q 'FAIL: this change ADDS' "$TMP/out" || { fail=$((fail + 1)); echo "SELFTEST FAIL: red, but without naming the rule"; }
git reset -q --hard HEAD~1

# --- en dash is equally forbidden, and is a different byte sequence ----------------------------
printf 'a new line with an %s in it\n' "$EN" >> clean.md
git add clean.md
git commit -q -m "plant an en dash"
rc=$(run_gate); note "en dash in the last commit, clean tree" 1 "$rc"
git reset -q --hard HEAD~1

# --- staged but uncommitted still works (the pre-commit path) ----------------------------------
printf 'staged line with an %s\n' "$EM" >> clean.md
git add clean.md
rc=$(run_gate); note "em dash staged, not yet committed" 1 "$rc"
git reset -q --hard HEAD

# --- unstaged working tree still works ---------------------------------------------------------
printf 'unstaged line with an %s\n' "$EM" >> clean.md
rc=$(run_gate); note "em dash unstaged in the working tree" 1 "$rc"
git checkout -q -- clean.md

# --- explicit base range mode -------------------------------------------------------------------
BASE=$(git rev-parse HEAD)
printf 'ranged line with an %s\n' "$EM" >> clean.md
git add clean.md
git commit -q -m "plant an em dash for the range check"
rc=$(run_gate "$BASE"); note "em dash inside an explicit base range" 1 "$rc"
git reset -q --hard "$BASE"

# --- nothing to grade must be CANNOT VERIFY, never a pass ---------------------------------------
# A repository whose HEAD has no parent has no last commit to diff, so every fallback is empty.
git init -q "$TMP/orphan"
( cd "$TMP/orphan" && git config user.name "CovexStudio selftest" && git config user.email "selftest@example.invalid" \
  && printf 'only commit\n' > a.md && git add a.md && git commit -q -m "root commit" ) 2>/dev/null
rc=$( cd "$TMP/orphan" && bash "$GATE" >"$TMP/out2" 2>&1; echo $? )
note "root commit, nothing to diff" 2 "$rc" "(rule 7: could not observe is not a pass)"
grep -q 'CANNOT VERIFY' "$TMP/out2" || { fail=$((fail + 1)); echo "SELFTEST FAIL: exited 2 without saying CANNOT VERIFY"; }

echo ""
echo "passed=$pass failed=$fail"
if [ "$fail" -ne 0 ]; then
  echo "check-no-emdash selftest FAIL"
  exit 1
fi
echo "check-no-emdash selftest PASS: the gate goes red on every planted dash and refuses to pass on an empty diff."
exit 0
