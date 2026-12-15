#!/usr/bin/env bash
# Selftest for the repository-root guard shared by every scan gate.
#
# WHY THIS EXISTS. Seven scripts opened with:
#
#     cd "$(git rev-parse --show-toplevel)" || exit 2
#
# which reads like a refusal and is DEAD CODE. When git fails, the command substitution is empty,
# and `cd ""` returns 0 without changing directory, so the `|| exit 2` branch is unreachable. The
# script then grades whatever directory it happened to start in. For a scan gate that means an
# empty result set, and an empty result set is the pass condition.
#
# Measured 2026-09-11, before the fix: with git off PATH, check-forbidden-names.sh printed
# "OK: no forbidden project/product names." and exited 0 having scanned nothing. In a directory
# that was not a git repository at all, containing a file that loudly violated the rule, it also
# printed OK and exited 0.
#
# This matters beyond a missing git binary. The documented workflow here is worktree-based, and a
# wt/ worktree whose gitdir link has rotted (parent clone moved or pruned) makes `git rev-parse`
# fail exactly the same way.
#
# Every gate below must exit 2 when the root cannot be resolved. Never 0, and never 1: rule 7 says
# "could not observe" is its own answer.
set -uo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

GATES=(
  check-forbidden-names
  check-mvp-exclusions
  check-no-emdash
  check-no-lucide-barrel
  check-no-payment-just-confirmed
  check-no-privacy-mixer
  ci-local
)

pass=0
fail=0

TMP=$(mktemp -d) || { echo "CANNOT VERIFY: no temp dir"; exit 2; }
cleanup() { rm -rf "$TMP"; }
trap cleanup EXIT

# A directory that is NOT a git repository, carrying content that several of these gates would
# fail on if they could see it. If a gate returns 0 here it is grading nothing and saying it is fine.
mkdir -p "$TMP/notarepo"
# The names are SPLIT here so this file passes check-forbidden-names.sh, which is the same trick
# that gate uses on its own pattern list. They reassemble at runtime, into a file created outside
# the repository. Learned the hard way: the first version of this selftest carried them verbatim
# and the neutrality gate failed the land, correctly.
printf '%s is our resolver and so is %s\n' 'Chain''link' 'Red''Stone' > "$TMP/notarepo/violation.md"

for g in "${GATES[@]}"; do
  script="$HERE/$g.sh"
  if [ ! -f "$script" ]; then
    fail=$((fail + 1)); echo "SELFTEST FAIL: [$g]: script not found at $script"
    continue
  fi
  out=$( cd "$TMP/notarepo" && bash "$script" 2>&1 ); rc=$?
  if [ "$rc" -eq 2 ]; then
    pass=$((pass + 1)); printf 'ok   [%s]: exit 2 outside a repository\n' "$g"
  else
    fail=$((fail + 1)); printf 'SELFTEST FAIL: [%s]: expected exit 2 outside a repository, got %s\n' "$g" "$rc"
    printf '%s\n' "$out" | head -3 | sed 's/^/        /'
  fi
  case "$out" in
    *"CANNOT VERIFY"*) : ;;
    *) fail=$((fail + 1)); printf 'SELFTEST FAIL: [%s]: refused without saying CANNOT VERIFY\n' "$g" ;;
  esac
done

# The premise itself, asserted rather than assumed: if `cd ""` ever starts returning non-zero, the
# original one-liner would have been fine and this whole guard is unnecessary. Pin the behaviour so
# a future reader does not have to take the comment on faith.
( cd "" ) 2>/dev/null
if [ $? -eq 0 ]; then
  pass=$((pass + 1)); echo 'ok   [premise]: `cd ""` returns 0, which is why the old one-liner was dead code'
else
  fail=$((fail + 1)); echo 'SELFTEST FAIL: [premise]: `cd ""` no longer returns 0; re-examine whether this guard is still needed'
fi

echo ""
echo "passed=$pass failed=$fail"
if [ "$fail" -ne 0 ]; then
  echo "repo-root guard selftest FAIL"
  exit 1
fi
echo "repo-root guard selftest PASS: every scan gate refuses with exit 2 when the repository root cannot be resolved."
exit 0
