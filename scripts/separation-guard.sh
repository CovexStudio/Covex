#!/usr/bin/env bash
# Separation guard: this repository must contain zero references to any external
# organisation, legacy host, or legacy infrastructure. Scans the full tree AND
# git metadata (remotes, commit authors). A single hit fails the build.
#
# Patterns are assembled from fragments so this script never itself contains a
# verbatim forbidden string (the guard must pass its own scan).
set -uo pipefail

ROOT="${SEPARATION_GUARD_ROOT:-$(cd "$(dirname "$0")/.." && pwd)}"
cd "$ROOT"

# --- forbidden patterns (fragment-assembled) ---
P1="THTPro""tocol"
P2="high""table"            # matches the bare word and the .pro domain
P3="kor""acle"
P4="178\.105\.76\.81"       # legacy server address
P5="oracle\.high""table"
P6="\bTHT\b"                # catches the spaced form of P1 (a LICENSE once used it)
P7="kaspa""rov"             # legacy operator home-dir handle
P8="HC_Volume"              # legacy hosting volume identifier
P9="Ska""sheZ"              # legacy git identity
PATTERNS="$P1|$P2|$P3|$P4|$P5|$P6|$P7|$P8|$P9"

FAIL=0

# THIS GUARD WALKS ALL HISTORY, AND A SHALLOW CLONE HIDES EXACTLY THE HISTORY IT SCANS.
# AGENTS.md rule 2 says so in writing, but nothing enforced it: measured 2026-09-11, a depth-1
# clone of this repository saw 1 commit instead of 857 and this guard printed
# "SEPARATION GUARD: clean (tree, remotes, authors, messages)" and exited 0. A violation in any of
# the other 856 commits would have sailed through, and rule 2 is the one that cannot be fixed
# forward: the bad commits have to be rebuilt. Refuse instead of guessing.
if [ "$(git rev-parse --is-shallow-repository 2>/dev/null)" = "true" ]; then
  echo "CANNOT VERIFY: this is a SHALLOW clone, so the history this guard exists to walk is not here." >&2
  echo "Run it against a full clone (git fetch --unshallow)." >&2
  exit 2
fi

# Count what will actually be walked, so the pass line can state it and an empty walk can refuse.
COMMITS=$(git rev-list --all --count 2>/dev/null || echo 0)
if [ "$COMMITS" -eq 0 ]; then
  echo "CANNOT VERIFY: zero commits reachable, so the author and message scans graded nothing." >&2
  exit 2
fi
TRACKED=$(git ls-files | wc -l)
if [ "$TRACKED" -eq 0 ]; then
  echo "CANNOT VERIFY: zero tracked files, so the tree scan graded nothing." >&2
  exit 2
fi

# 1) Working tree (tracked files only; case-insensitive), excluding this guard.
TREE_HITS=$(git grep -I -i -n -E "$PATTERNS" -- . \
  ':(exclude)scripts/separation-guard.sh' || true)
if [ -n "$TREE_HITS" ]; then
  echo "SEPARATION GUARD: forbidden string in tracked tree:"
  echo "$TREE_HITS"
  FAIL=1
fi

# 2) Git remotes.
REMOTE_HITS=$(git remote -v | grep -i -E "$PATTERNS" || true)
if [ -n "$REMOTE_HITS" ]; then
  echo "SEPARATION GUARD: forbidden string in git remotes:"
  echo "$REMOTE_HITS"
  FAIL=1
fi

# 3) Commit authors/committers. Historical near-miss identities exist on main
# before the identity ratchet. New commits after that parent must be CovexStudio.
# Do not rewrite shared history to make this green.
RATCHET_PARENT="bec541c152248ad3aeeb12527eee9f41ce53c536"
if ! git cat-file -e "${RATCHET_PARENT}^{commit}" 2>/dev/null; then
  echo "CANNOT VERIFY: identity ratchet parent $RATCHET_PARENT is not in this clone." >&2
  exit 2
fi
AUTHOR_HITS=""
while IFS= read -r line; do
  [ -z "$line" ] && continue
  sha=${line%% *}
  ident=${line#* }
  if git merge-base --is-ancestor "$sha" "$RATCHET_PARENT" 2>/dev/null; then
    continue
  fi
  AUTHOR_HITS="${AUTHOR_HITS}${ident}"$'\n'
done < <(git log --all --format='%H %an %ae %cn %ce' | grep -i -v -E '^[0-9a-f]{40} CovexStudio ' || true)
AUTHOR_HITS=$(printf '%s' "$AUTHOR_HITS" | sort -u | sed '/^$/d')
if [ -n "$AUTHOR_HITS" ]; then
  echo "SEPARATION GUARD: unexpected commit identity after identity ratchet $RATCHET_PARENT (must be CovexStudio):"
  echo "$AUTHOR_HITS"
  FAIL=1
fi

# 4) Commit messages. Historical commits named a forbidden product in the
# subject or body. Those SHAs are baseline history. A new commit with a forbidden
# string is a policy violation.
HISTORICAL_MSG_SHAS='
1ead858a570b6b073828dbcada63ad4b1a024cce
22402aefebb5d332d85902dad71fabd47fc00acb
368127827b15127a7b958e6a388dd5488c76d68e
40dc57f9fde72ca41ed8c33be22f9ab699a9c472
565b11396cbf45155a760282141dbb9286a23d18
5958033b8692daa89424391c790ff223b2df0552
65e89abe31e826caf67124eb8ce2d1bb8c0c5c4e
66dc139e4c8a285792cc3cf3d571613ecdc9728d
8b169912d7c9470c6691428c9b4109cecab932ef
98f0a94d5194c49919a26a7069f210da323f03ff
d152c76f696b9e04270115ea9a489ca2a059c2de
d6922aead7315e68ee91e345f2e1bca54b24c87d
'
MSG_HITS=""
while IFS= read -r line; do
  [ -z "$line" ] && continue
  sha=${line%% *}
  if printf '%s' "$HISTORICAL_MSG_SHAS" | grep -q "$sha"; then
    continue
  fi
  MSG_HITS="${MSG_HITS}${line}"$'\n'
done < <(git log --all --format='%H %s' | grep -i -E "$PATTERNS" || true)
if [ -n "$MSG_HITS" ]; then
  echo "SEPARATION GUARD: forbidden string in commit messages after the historical baseline:"
  echo "$MSG_HITS"
  FAIL=1
fi

if [ "$FAIL" -ne 0 ]; then
  echo "SEPARATION GUARD: FAIL"
  exit 1
fi
echo "SEPARATION GUARD: clean (graded $TRACKED tracked file(s), $COMMITS commit(s) across all refs, plus remotes)"
