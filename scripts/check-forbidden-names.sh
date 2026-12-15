#!/usr/bin/env bash
# Covex neutrality + separation gate.
#
# Covex is provider-neutral: it ships oracle connectors but is never itself a provider and
# advertises no specific one. Two classes of name must NEVER appear anywhere in the tree:
#   1. Any independent oracle project. Covex links to no such project in either direction.
#   2. Any specific third-party oracle product, named as a connectable or comparable resolver.
#
# This is a FULL-TREE gate (not forward-only): the names must be zero. It excludes vendored deps,
# build output, lockfiles, and this script itself (which necessarily lists the names).
#
#   scripts/check-forbidden-names.sh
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

# Curated, distinctive patterns chosen to avoid false positives (no generic words).
# Fragment-assembled so this file never contains a gated name verbatim.
PATTERN='[Kk]or''acle|Kaskad|Chain''link|Red''Stone|Tel''lor|Switch''board|Band Pro''tocol'

# The pathspec is shared by the scan and by the count below, so the number a pass reports is the
# number actually graded, not an estimate of it.
SPEC=( ':!**/node_modules/**' ':!**/dist/**' ':!**/*-lock.json' ':!**/package-lock.json'
       ':!scripts/check-forbidden-names.sh' )

# --untracked matters: this header promises a FULL-TREE zero, but a plain `git grep` reads the index
# and working tree only, so a brand-new file carrying a gated name was invisible until someone
# staged it. Measured 2026-09-11: identical bytes returned OK untracked and FAIL once added.
N=$(git ls-files --cached --others --exclude-standard -- "${SPEC[@]}" 2>/dev/null | wc -l)

# Capture the status instead of discarding it. `|| true` collapsed "no match" (git grep exit 1) and
# "could not run at all" (exit >1: bad pathspec, broken repo, git missing) into the same empty
# result, and an empty result is the pass condition. That is a pass reported by a scan that never ran.
HITS=$(git grep --untracked -nIE "$PATTERN" -- "${SPEC[@]}" 2>/dev/null)
rc=$?
if [ "$rc" -gt 1 ]; then
  echo "CANNOT VERIFY: git grep failed (exit $rc), so this gate graded nothing." >&2
  exit 2
fi
if [ "$N" -eq 0 ]; then
  echo "CANNOT VERIFY: zero files matched the scan pathspec, so this gate graded nothing." >&2
  exit 2
fi

if [ -n "$HITS" ]; then
  echo "FAIL: a forbidden project/product name appears in the tree. Covex must stay"
  echo "provider-neutral and must not name the separate oracle project or any specific"
  echo "third-party oracle product. Use generic wording (the oracle service, an external"
  echo "resolver, a provider) instead:"
  echo "$HITS"
  exit 1
fi
# Paths are public when shipped. A stub whose contents are clean still names
# the other product in the URL.
NAMEHITS=$(git ls-files --cached --others --exclude-standard -- "${SPEC[@]}" | grep -iE "$PATTERN" || true)
if [ -n "$NAMEHITS" ]; then
  echo "FAIL: a forbidden project/product name appears in a file path. Covex must stay"
  echo "provider-neutral and must not name the separate oracle project in a shipped path:"
  echo "$NAMEHITS"
  exit 1
fi

echo "OK: no forbidden project/product names (graded $N file(s), tracked and untracked)."
exit 0
