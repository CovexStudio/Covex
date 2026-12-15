#!/usr/bin/env bash
# Covex honesty gate: forbid any NEW use of the dishonest "payment_just_confirmed"
# sessionStorage key. That key claimed payment was confirmed at broadcast time,
# before the funding tx was on-chain. It was deleted from the live tree as a
# functional no-op (no live reader). Stale copies still exist in agent worktrees
# under repo/.claude/worktrees/agent-*/; this gate stops them being resurrected
# by a future copy-from-worktree.
#
# Forward gate (same pattern as scripts/check-no-emdash.sh): only inspects ADDED
# lines in a diff, so legacy occurrences in stale worktrees / archived docs are
# grandfathered until those files are touched.
#
# Usage:
#   scripts/check-no-payment-just-confirmed.sh                 # local: staged
#   scripts/check-no-payment-just-confirmed.sh <base-ref>      # CI: <base>...HEAD
#
# Exit 1 (and print offending added lines) if a new write or read shows up.
set -uo pipefail
# Resolve the repository root, and REFUSE if it cannot be resolved. The obvious one-liner,
# `cd "$(git rev-parse --show-toplevel)" || exit 2`, is DEAD CODE: when git fails the command
# substitution is empty, and `cd ""` returns 0 without changing directory, so the `|| exit 2`
# branch is unreachable. The script then carries on from whatever directory it happened to start
# in and grades that instead, which for a scan gate means an empty result, which means a pass.
# Measured 2026-09-11: with git off PATH, check-forbidden-names.sh printed
# "OK: no forbidden project/product names." and exited 0 having scanned nothing.
_top=$(git rev-parse --show-toplevel 2>/dev/null)
if [ -z "$_top" ]; then
  echo "CANNOT VERIFY: could not resolve the repository root, so this gate graded nothing." >&2
  exit 2
fi
cd "$_top" || { echo "CANNOT VERIFY: could not enter the repository root $_top." >&2; exit 2; }

BASE="${1:-}"
GRADED=""
if [ -n "$BASE" ] && [ "$BASE" != "0000000000000000000000000000000000000000" ]; then
  DIFF=$(git diff "$BASE"...HEAD 2>/dev/null || git diff "$BASE" HEAD 2>/dev/null || git diff HEAD~1 HEAD)
  GRADED="$BASE...HEAD"
else
  DIFF=$(git diff --cached)
  GRADED="staged changes"
  if [ -z "$DIFF" ]; then
    DIFF=$(git diff)
    GRADED="the unstaged working tree"
  fi
  if [ -z "$DIFF" ]; then
    # A CLEAN TREE USED TO FALL THROUGH HERE WITH AN EMPTY DIFF AND PRINT "OK", having inspected
    # nothing. Measured 2026-09-11: a real payment_just_confirmed use was committed into the tree
    # and this gate still reported "no new uses introduced" and exited 0. scripts/ci-local.sh calls
    # this gate with NO base at all, and ops/ci-full.ps1 runs it on a freshly merged main with a
    # clean tree, so a money-honesty rule was graded zero times on every land. Same defect as
    # check-no-emdash.sh carried until it was fixed; that one at least received a base on branches.
    DIFF=$(git diff HEAD~1 HEAD 2>/dev/null || true)
    GRADED="the last commit (HEAD~1...HEAD)"
  fi
fi

# Rule 7: a check that could not observe what it grades exits 2, and never prints a pass.
if [ -z "$DIFF" ]; then
  echo "CANNOT VERIFY: there is no diff to inspect ($GRADED was empty), so this gate graded nothing."
  echo "Pass an explicit base to grade a range: scripts/check-no-payment-just-confirmed.sh <base-ref>"
  exit 2
fi

# Added content lines only (start with a single +, not the +++ file header).
# Match only the WRITE/READ forms (sessionStorage / localStorage .setItem/.getItem/
# .removeItem with the literal key). This way prose mentions in this repo's own
# docs ("the dead `payment_just_confirmed` marker was removed") and the script
# self-reference in ci-local.sh do not trip the gate; only resurrected USES do.
HITS=$(printf '%s\n' "$DIFF" \
  | grep -E '^\+([^+]|$)' \
  | LC_ALL=C grep -nE $'(setItem|getItem|removeItem)[[:space:]]*\\([[:space:]]*[\x27"]payment_just_confirmed[\x27"]' \
  || true)

if [ -n "$HITS" ]; then
  echo "FAIL: this change ADDS a use of 'payment_just_confirmed'."
  echo "That key is a dishonest 'confirmed at broadcast' claim and was deleted."
  echo "Use 'payment_broadcast_tx' (a pending HINT) and let /api/paid-status decide tier:"
  echo "------------------------------------------------------------------"
  printf '%s\n' "$HITS" | head -50
  echo "------------------------------------------------------------------"
  exit 1
fi
# Say what was graded. A bare OK cannot be told apart from a gate that read an empty diff.
ADDED=$(printf '%s\n' "$DIFF" | grep -cE '^\+([^+]|$)' || true)
echo "OK: no new 'payment_just_confirmed' uses introduced (graded $GRADED, $ADDED added line(s))."
