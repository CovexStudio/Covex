#!/usr/bin/env bash
# Covex gate: the age-verification circuit stays OUT of this repository.
#
# Owner directive, 2026-08-11: age verification is removed from the product entirely, not just
# hidden from a surface. The first attempt at this removed it from the BUILD section only and
# left it live in the ZK prover suite, where the owner found it still running at
# /sandbox?mode=prove. A filter on one surface is not a removal; this gate is what makes the
# removal a property of the tree instead of a property of one page.
#
# WHAT IT SCANS. Every tracked file, for the circuit id and its aliases. That is deliberately
# wider than the frontend: the circuit had a circom source, served wasm/zkey/vkey artifacts, a
# registry entry, a backend compiler arm, a published config-schema enum value, and prose in
# four docs. Anything less than a whole-tree scan would have missed most of them.
#
# The pattern is assembled from fragments so this gate never contains the banned token verbatim
# and can pass its own scan (the same trick scripts/check-forbidden-names.sh uses). Its selftest
# and this script are excluded by pathspec for the same reason.
#
# EXIT CODES (rule 7): 0 clean, 1 a reference is back, 2 could not verify.
set -u

cd "$(git rev-parse --show-toplevel 2>/dev/null)" || {
  echo "CANNOT VERIFY: not inside a git repository, so nothing could be graded."
  exit 2
}

# Fragment assembly: "age" + the suffixes the circuit shipped under.
#
# THE PATTERN WAS TOO NARROW ONCE ALREADY. It listed only the primary id and its short form, so
# it passed a tree that still served a SECOND age-gating template under a different id
# ("age-gate" / "Age Gate" / "gate-age-gate"), which reached production and was found by
# querying the live marketplace, not by this gate. A removal gate that only knows one spelling
# of the thing it removes is a gate for that spelling, not for the feature. The id-shaped
# alternatives are matched here; the prose form is handled separately below because "age" alone
# is far too common a substring (preimage, message, storage, average) to match bare.
A='age'
PAT="${A}_verification|${A}_verify|${A}-verification|${A}-gate|${A}_gate|AgeVerif|AgeGate|AGE_VERIFY|AGE_GATE"
# Prose the product used to describe the feature, matched as whole phrases so ordinary words
# containing the letters "age" never trip it.
PROSE="prove ${A} over|prove ${A} >=|${A} over a threshold|${A}-gated|${A} verification|Age Gate|Age-Over-Threshold"

FILES=$(git ls-files -- . \
  ':(exclude)scripts/check-identity-circuit-removed.sh' \
  ':(exclude)scripts/check-identity-circuit-removed.selftest.sh')

if [ -z "$FILES" ]; then
  echo "CANNOT VERIFY: git ls-files returned nothing, so this gate inspected no files."
  exit 2
fi

# TWO axes, because the circuit lived in both and a content-only scan is not a removal.
# The selftest planted zk/<id>.circom holding "template AgeCheck() {}" - a file whose PATH names
# the circuit while its CONTENT never does - and a content-only grep called that tree clean. The
# deleted circom source, its generated _js directory and every served wasm/zkey/vkey artifact had
# exactly that shape, so path matching is the axis that actually covers what was removed.
PATH_HITS=$(printf '%s\n' "$FILES" | tr -d '\r' | grep -E "$PAT" | sed 's/^/  (path) /')
TEXT_HITS=$(printf '%s\n' "$FILES" | tr -d '\r' | xargs -d '\n' grep -nIE "$PAT" 2>/dev/null | sed 's/^/  (text) /')
PROSE_HITS=$(printf '%s\n' "$FILES" | tr -d '\r' | xargs -d '\n' grep -nIEi "$PROSE" 2>/dev/null | sed 's/^/  (prose) /')
HITS=$(printf '%s\n%s\n%s' "$PATH_HITS" "$TEXT_HITS" "$PROSE_HITS" | grep -v '^$')

if [ -n "$HITS" ]; then
  echo "FAIL: the age-verification circuit is back in the tree:"
  printf '%s\n' "$HITS" | head -40
  echo ""
  echo "It was removed on 2026-08-11 by owner directive: circom source, served artifacts,"
  echo "registry entries, the backend compiler arm, the config-schema enum value and the docs."
  echo "If it is genuinely being reinstated, that is an owner decision, not a merge conflict fix."
  exit 1
fi

echo "AGE-VERIFICATION GATE: clean ($(printf '%s\n' "$FILES" | wc -l | tr -d ' ') tracked file(s) inspected)."
exit 0
