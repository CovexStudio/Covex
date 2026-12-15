#!/usr/bin/env bash
# Covex style gate: forbid em dashes (U+2014) and en dashes (U+2013).
#
# Forward gate by design: the ~600 legacy occurrences (old code comments + dated
# docs) are grandfathered. This script only inspects ADDED lines in a diff, so it
# blocks any NEW em/en dash without demanding a noisy retroactive sweep. As legacy
# files are touched they get cleaned, and the count trends to zero.
#
# Usage:
#   scripts/check-no-emdash.sh                 # local: inspect staged changes (pre-commit)
#   scripts/check-no-emdash.sh <base-ref>      # CI: inspect <base-ref>...HEAD
#
# Exit 1 (and print the offending added lines) if any new em/en dash is found.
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
  # CI mode: only the lines this push/PR introduced vs its base/parent.
  DIFF=$(git diff "$BASE"...HEAD 2>/dev/null || git diff "$BASE" HEAD 2>/dev/null || git diff HEAD~1 HEAD)
  GRADED="$BASE...HEAD"
else
  # Local mode: staged changes, falling back to the working tree if nothing staged.
  DIFF=$(git diff --cached)
  GRADED="staged changes"
  if [ -z "$DIFF" ]; then
    DIFF=$(git diff)
    GRADED="the unstaged working tree"
  fi
  if [ -z "$DIFF" ]; then
    # A CLEAN TREE USED TO FALL THROUGH HERE WITH AN EMPTY DIFF AND PRINT "OK", having inspected
    # nothing at all. That is not a hypothetical: scripts/ci-local.sh passes NO base when HEAD is
    # main, and ops/land.ps1 runs the gate on the freshly merged main with a clean tree, so this
    # rule was graded exactly zero times at the one moment it decides whether a merge may ship.
    # Grade the last commit instead, which on a merged main is the merge itself.
    DIFF=$(git diff HEAD~1 HEAD 2>/dev/null || true)
    GRADED="the last commit (HEAD~1...HEAD)"
  fi
fi

# Rule 7: a check that could not observe what it grades exits 2, and NEVER prints a pass. An empty
# diff here means every fallback above found nothing to read, so this run has no opinion to offer.
if [ -z "$DIFF" ]; then
  echo "CANNOT VERIFY: there is no diff to inspect ($GRADED was empty), so this gate graded nothing."
  echo "Pass an explicit base if you meant to grade a range: scripts/check-no-emdash.sh <base-ref>"
  exit 2
fi

# Added content lines only (start with a single +, not the +++ file header).
# Match the raw UTF-8 byte sequences for em dash (E2 80 94) and en dash (E2 80 93)
# under LC_ALL=C so it works in both UTF-8 (CI) and non-UTF-8 (git-bash) locales -
# grep -P needs a UTF-8 locale and silently no-ops without one (a false negative).
HITS=$(printf '%s\n' "$DIFF" | grep -E '^\+([^+]|$)' | LC_ALL=C grep -nE $'\xe2\x80\x94|\xe2\x80\x93' || true)

if [ -n "$HITS" ]; then
  echo "FAIL: this change ADDS em/en dashes, which the Covex style rule forbids."
  echo "Replace them with a hyphen, ' - ', a comma, or a sentence break:"
  echo "------------------------------------------------------------------"
  printf '%s\n' "$HITS" | head -50
  echo "------------------------------------------------------------------"
  exit 1
fi
# Say what was graded. A bare "OK" is how this gate spent so long looking healthy while inspecting
# an empty diff: the reader cannot tell "checked and clean" from "checked nothing" without it.
ADDED=$(printf '%s\n' "$DIFF" | grep -cE '^\+([^+]|$)' || true)
echo "OK: no new em/en dashes introduced (graded $GRADED, $ADDED added line(s))."
