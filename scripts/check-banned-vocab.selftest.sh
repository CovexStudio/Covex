#!/usr/bin/env bash
# VERIFY THE VERIFIER for scripts/check-banned-vocab.sh.
#
# That gate will spend almost all of its life printing "clean", and a green tick from a
# check that cannot go red is worse than no check at all. So this feeds it broken worlds
# and demands each one goes red for the right reason, plus good worlds and demands those
# stay green (a check that always fails would "catch" everything and be equally worthless).
#
# Structure follows scripts/check-treasury-address-agreement.selftest.sh: hermetic fixture
# trees under a temporary directory, built by copying the real trust surfaces and then
# breaking one thing at a time. The planted violations are assembled from string fragments
# (same trick as the gate itself) so this file passes every scan that might read it.
#
#   bash scripts/check-banned-vocab.selftest.sh
#
# Exit 0 only if every case behaved exactly as demanded.
set -uo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
CHECKER="$HERE/check-banned-vocab.sh"
REPO="$(cd "$HERE/.." && pwd)"
[ -f "$CHECKER" ] || { echo "FAIL: cannot find $CHECKER"; exit 2; }

WORK=$(mktemp -d 2>/dev/null) || { echo "FAIL: mktemp -d does not work here, so nothing can be tested"; exit 2; }
trap 'rm -rf "$WORK"' EXIT

CASES=0
FAILURES=0

# ---- fixture: a copy of the real trust surfaces (the exact list the gate scans) ---------------
# This MUST stay equal to TRUST_SURFACES + RATCHET_SURFACES in the gate: the gate refuses to
# grade a tree with a file missing (exit 2), so a fixture short of the gate's list turns every
# case below into a CANNOT VERIFY instead of a real result. The last entry is the one
# ratcheted file, copied so layer C has something to count; the one above it moved from that
# list into zero tolerance when its count reached 0, and stays here either way.
SOURCES="
README.md
frontend/index.html
frontend/src/App.jsx
frontend/src/lib/enforcement-copy.js
frontend/src/lib/trustInfo.js
frontend/src/components/TransparencyModal.jsx
frontend/src/components/RouteMeta.jsx
frontend/src/components/TierTransparency.jsx
frontend/src/components/RecoveryKitModal.jsx
frontend/src/components/SilverTerminal.jsx
frontend/src/components/HonestLimits.jsx
frontend/src/components/OnChainLockSection.jsx
frontend/src/pages/Readme.jsx
frontend/src/pages/Whitepaper.jsx
frontend/src/pages/Recover.jsx
frontend/src/pages/Privacy.jsx
frontend/src/pages/Terms.jsx
frontend/src/pages/Risk.jsx
frontend/src/pages/About.jsx
frontend/src/pages/Explorer.jsx
frontend/src/pages/Pricing.jsx
frontend/src/pages/Treasury.jsx
frontend/src/pages/CovenantInteractive.jsx
frontend/src/pages/CovenantStudio.jsx
frontend/src/components/CovexTerminal.jsx
frontend/src/lib/puckConfig.jsx
"

# The pristine copy is built ONCE and every fixture is a recursive copy of it. Building it per
# fixture meant one `cp` per source file per case, which is thousands of processes across this
# file and made the selftest slow enough to be worth skipping.
PRISTINE="$WORK/__pristine"
# Isolate fixtures from repository copy debt. Layer A grades the gate, not today's
# trust-surface wording. puckConfig.jsx stays a copy because the ratchet pin is a
# real-file hit count.
build_pristine() {
  local rel
  for rel in $SOURCES; do
    [ -f "$REPO/$rel" ] || { echo "FAIL: fixture source $rel is missing from the repository" >&2; return 1; }
    mkdir -p "$PRISTINE/$(dirname "$rel")"
    if [ "$rel" = "frontend/src/lib/puckConfig.jsx" ]; then
      cp "$REPO/$rel" "$PRISTINE/$rel"
    else
      printf 'clean covenant fixture for %s\n' "$rel" > "$PRISTINE/$rel"
    fi
  done
}
build_pristine || exit 2

new_tree() { # <name> -> echoes the path of a fresh good fixture
  local dir="$WORK/$1"
  rm -rf "$dir"
  cp -r "$PRISTINE" "$dir" || return 1
  printf '%s' "$dir"
}

# ---- case runners -------------------------------------------------------------------------------
# expect_red <name> <expected-substring> <expected-exit> <cmd...>
expect_red() {
  local name="$1" needle="$2" want_rc="$3"; shift 3
  local out rc
  CASES=$((CASES + 1))
  out=$("$@" 2>&1); rc=$?
  if [ "$rc" = "0" ]; then
    echo "FAIL [$name]: the gate PASSED a world it must reject (the vacuous-pass failure mode)."
    printf '%s\n' "$out" | sed 's/^/             | /'
    FAILURES=$((FAILURES + 1)); return
  fi
  if [ -n "$want_rc" ] && [ "$rc" != "$want_rc" ]; then
    echo "FAIL [$name]: went red with exit $rc, but exit $want_rc was demanded (pass, fail and"
    echo "             cannot-verify must stay distinguishable)."
    printf '%s\n' "$out" | sed 's/^/             | /'
    FAILURES=$((FAILURES + 1)); return
  fi
  if ! printf '%s' "$out" | grep -qF "$needle"; then
    echo "FAIL [$name]: went red, but for the wrong reason. Expected output containing:"
    echo "             '$needle'"
    printf '%s\n' "$out" | sed 's/^/             | /'
    FAILURES=$((FAILURES + 1)); return
  fi
  echo "ok   [$name]: red, and for the right reason (exit $rc)"
}

# expect_green <name> <cmd...>
expect_green() {
  local name="$1"; shift
  local out rc
  CASES=$((CASES + 1))
  out=$("$@" 2>&1); rc=$?
  if [ "$rc" != "0" ]; then
    echo "FAIL [$name]: the gate REJECTED a good world. A gate that cannot go green gets"
    echo "             switched off and takes the real findings with it."
    printf '%s\n' "$out" | sed 's/^/             | /'
    FAILURES=$((FAILURES + 1)); return
  fi
  echo "ok   [$name]: green"
}

# ---- planted violations, one per cluster, fragment-assembled ------------------------------------
V1="the jackpo""t doubles every round"
V2="predic""tion markets resolve here"
V3="guaranteed AP""Y for every staker"
V4="w""e hold your funds until settlement"
V5="a simulated recompu""table Cove""x engine that replays the public move log"

# Single-token variants of clusters 4 and 5. V5 above carries TWO cluster-5 tokens, so it
# would stay red even if one pattern fragment were silently broken; these isolate the
# fragments that a quoting mistake in the gate can unenforce without any other case noticing
# (that exact bug was caught here during iter-02, and only because a case demanded red).
V4B="the escro""w agent is a truste""d third party"
V5B="the result stays recompu""table by anyone who reads the log"

# The language policy's THREE canonical Wrong sentences for the custody-grammar rule,
# quoted verbatim (fragment-assembled). Before iter-02 all three passed this gate clean,
# which is the whole reason cluster 4 was rewritten from four fixed phrases into the rule.
# If any of these three ever goes green again, the rule has been silently unenforced.
W1="Cove""x releases the funds when both sides sign."
W2="Deposi""t your KAS with Cove""x."
W3="Cove""x refunds you after the deadline."

# Lines that MUST stay green. These are the exact shapes the real trust surfaces ship in,
# and they are what stops the cluster-4 and cluster-5 patterns from being over-broad:
#   G_NEG   the non-custody negations (about 20 live "holds no ..." sentences depend on it);
#   G_RUNS  the platform name + "runs", which cluster 5's word boundary must not catch;
#   G_PAST  the honest PAST-TENSE historical disclosure that the retired service is gone.
G_NEG="Cove""x holds no keys of any kind, cannot move your funds, and never refunds anyone."
G_RUNS="Cove""x runs no real-world-data oracle and runs on Kaspa only."
G_PAST="The historical path where Cove""x re-derived a result from a replayable log is preserved only on a deferred branch."

# Cluster 3, both directions. Until iter-03 the financial-gains word was banned as a bare
# plural, which is also the third-person VERB, so the gate reddened on ordinary comments and
# on a JSDoc tag. Nothing in this file demanded green on a truthful line, so nobody noticed.
# G3_BAD is the promise the cluster exists to stop; the three G3_OK lines are the exact
# shapes that were failing CI on honest additions.
G3_BAD="guaranteed retur""ns of 12% every month"
G3_OK1=" * @retur""ns {string} the bech32 address, or '' when unknown"
G3_OK2="the refund branch retur""ns the funds to the buyer after the deadline"
G3_OK3="// Retur""ns '' when the covenant binds no resolver."

# An approved boundary sentence (exact allowlisted content, fragment-assembled): planting
# it anywhere must stay green, because the allowlist matches trimmed line content.
ALLOWED="incites violence or hatred; promotes or operates gambling, bet""ting, predic""tion markets, or"

# ---- layer A: the good world must pass -----------------------------------------------------------
T=$(new_tree good) || exit 2
expect_green "tree: good fixture passes" bash "$CHECKER" --tree "$T"

# ---- layer A: each cluster violation must go red --------------------------------------------------
T=$(new_tree bad1) || exit 2
printf '\n%s\n' "$V1" >> "$T/frontend/src/pages/Whitepaper.jsx"
expect_red "tree: cluster 1 planted" "cluster-1-chance" 1 bash "$CHECKER" --tree "$T"

T=$(new_tree bad2) || exit 2
printf '\n%s\n' "$V2" >> "$T/frontend/src/lib/enforcement-copy.js"
expect_red "tree: cluster 2 planted" "cluster-2-market" 1 bash "$CHECKER" --tree "$T"

T=$(new_tree bad3) || exit 2
printf '\n%s\n' "$V3" >> "$T/frontend/src/components/RouteMeta.jsx"
expect_red "tree: cluster 3 planted" "cluster-3-performance" 1 bash "$CHECKER" --tree "$T"

T=$(new_tree bad4) || exit 2
printf '\n%s\n' "$V4" >> "$T/README.md"
expect_red "tree: cluster 4 planted" "cluster-4-custody" 1 bash "$CHECKER" --tree "$T"

T=$(new_tree bad5) || exit 2
printf '\n%s\n' "$V5" >> "$T/frontend/src/pages/Readme.jsx"
expect_red "tree: cluster 5 planted" "cluster-5-retired" 1 bash "$CHECKER" --tree "$T"

T=$(new_tree bad4b) || exit 2
printf '\n%s\n' "$V4B" >> "$T/frontend/src/pages/Privacy.jsx"
expect_red "tree: cluster 4 fixed phrases planted alone" "cluster-4-custody" 1 bash "$CHECKER" --tree "$T"

T=$(new_tree bad5b) || exit 2
printf '\n%s\n' "$V5B" >> "$T/frontend/src/components/RecoveryKitModal.jsx"
expect_red "tree: cluster 5 adjective planted alone" "cluster-5-retired" 1 bash "$CHECKER" --tree "$T"

# ---- layer A: the policy's three canonical Wrong sentences must each go red -----------------------
# These are the regression cases for the iter-01 finding that the custody-grammar RULE had no
# grep behind it. One case per sentence, so a partial rewrite of cluster 4 cannot hide behind
# the other two.
i=0
for W in "$W1" "$W2" "$W3"; do
  i=$((i + 1))
  T=$(new_tree "badgrammar$i") || exit 2
  printf '\n%s\n' "$W" >> "$T/frontend/src/components/TierTransparency.jsx"
  expect_red "tree: custody-grammar Wrong sentence $i planted" "cluster-4-custody" 1 bash "$CHECKER" --tree "$T"
done

# ---- layer A: the shapes that must NOT be caught ---------------------------------------------------
# An over-broad cluster 4 or 5 would fire on the honest copy the trust surfaces actually ship,
# and a gate that reddens on the truth gets switched off. Prove each carve-out separately.
T=$(new_tree greenneg) || exit 2
printf '\n%s\n' "$G_NEG" >> "$T/frontend/src/App.jsx"
expect_green "tree: non-custody negations stay green" bash "$CHECKER" --tree "$T"

T=$(new_tree greenruns) || exit 2
printf '\n%s\n' "$G_RUNS" >> "$T/frontend/src/pages/Whitepaper.jsx"
expect_green "tree: platform-name + runs stays green" bash "$CHECKER" --tree "$T"

T=$(new_tree greenpast) || exit 2
printf '\n%s\n' "$G_PAST" >> "$T/frontend/src/pages/Whitepaper.jsx"
expect_green "tree: past-tense historical disclosure stays green" bash "$CHECKER" --tree "$T"

# ---- layer A: cluster 3 is the NOUN, not the verb --------------------------------------------------
T=$(new_tree bad3noun) || exit 2
printf '\n%s\n' "$G3_BAD" >> "$T/frontend/src/pages/Readme.jsx"
expect_red "tree: cluster 3 noun shape planted" "cluster-3-performance" 1 bash "$CHECKER" --tree "$T"

i=0
for G in "$G3_OK1" "$G3_OK2" "$G3_OK3"; do
  i=$((i + 1))
  T=$(new_tree "green3_$i") || exit 2
  printf '\n%s\n' "$G" >> "$T/frontend/src/pages/CovenantInteractive.jsx"
  expect_green "tree: cluster 3 verb shape $i stays green" bash "$CHECKER" --tree "$T"
done

# ---- layer A: an allowlisted line stays green, even re-indented -----------------------------------
T=$(new_tree allowed) || exit 2
printf '\n        %s\n' "$ALLOWED" >> "$T/frontend/src/pages/Privacy.jsx"
expect_green "tree: allowlisted boundary sentence passes" bash "$CHECKER" --tree "$T"

# ---- layer A: NON-VACUITY: a missing trust surface must be CANNOT VERIFY, not a pass --------------
T=$(new_tree surface_gone) || exit 2
rm -f "$T/frontend/src/lib/trustInfo.js"
expect_red "tree: trust surface missing" "CANNOT VERIFY" 2 bash "$CHECKER" --tree "$T"

# ---- layer C: the ratchet ---------------------------------------------------------------------
# One ratcheted file is left, and the number of banned lines in it is pinned. The whole value
# of that pin is that it can only go DOWN, so both directions have to be proven: one more line
# is a new violation, one fewer means the pin is stale and is now hiding a line that could come
# back. A pin nobody can move in either direction is decoration.
#
# These two cases used to plant into and cut out of CovexTerminal.jsx. That file reached zero
# and moved into TRUST_SURFACES, so the cases move with the ratchet, to puckConfig.jsx. If they
# had been left pointing at the old file they would still have gone red, on the ZERO-TOLERANCE
# layer, with a different message and while proving nothing at all about the ratchet: exactly
# the shape of a selftest that has quietly stopped grading what it names.
T=$(new_tree ratchet_up) || exit 2
printf '\n%s\n' "$V1" >> "$T/frontend/src/lib/puckConfig.jsx"
expect_red "ratchet: one MORE banned line than the baseline" "A NEW one landed here" 1 bash "$CHECKER" --tree "$T"

T=$(new_tree ratchet_down) || exit 2
# One of the three lines the puckConfig baseline counts: the OddsBar block reading the
# per-side multiplier field off metadata.live.
RM_FRAGMENT="const lo = live.od""ds &&"
grep -Fv "$RM_FRAGMENT" "$T/frontend/src/lib/puckConfig.jsx" > "$T/ct.tmp" \
  && mv "$T/ct.tmp" "$T/frontend/src/lib/puckConfig.jsx"
expect_red "ratchet: FEWER banned lines demands the baseline be lowered" "The baseline is stale" 1 \
  bash "$CHECKER" --tree "$T"

T=$(new_tree ratchet_gone) || exit 2
rm -f "$T/frontend/src/lib/puckConfig.jsx"
expect_red "ratchet: a ratcheted file is missing" "CANNOT VERIFY" 2 bash "$CHECKER" --tree "$T"

# ---- layer B fixtures: a throwaway git repo -------------------------------------------------------
GITC() { git -C "$1" -c user.name=CovexStudio -c user.email=307423056+CovexStudio@users.noreply.github.com "${@:2}"; }
new_repo() { # <name> -> echoes path; one clean base commit
  local dir="$WORK/$1"
  rm -rf "$dir"
  mkdir -p "$dir"
  git -C "$dir" init -q || return 1
  # The fixture is LF-only by construction; pin it so a Windows autocrlf default cannot
  # spray "LF will be replaced by CRLF" warnings across the selftest output.
  git -C "$dir" config core.autocrlf false
  printf 'clean covenant prose\n' > "$dir/notes.md"
  GITC "$dir" add -A >/dev/null && GITC "$dir" commit -qm "base" || return 1
  printf '%s' "$dir"
}
run_in() { local dir="$1"; shift; (cd "$dir" && "$@"); }

R=$(new_repo diffgood) || { echo "FAIL: cannot build a fixture git repo"; exit 2; }
BASE=$(git -C "$R" rev-parse HEAD)
printf 'another clean line about redeem scripts\n' >> "$R/notes.md"
GITC "$R" add -A >/dev/null && GITC "$R" commit -qm "clean addition"
expect_green "diff: clean addition passes" run_in "$R" bash "$CHECKER" --diff "$BASE"

# each cluster violation, added on top of the base, must go red
i=0
for V in "$V1" "$V2" "$V3" "$V4" "$V5"; do
  i=$((i + 1))
  R=$(new_repo "diffbad$i") || exit 2
  BASE=$(git -C "$R" rev-parse HEAD)
  printf '%s\n' "$V" >> "$R/notes.md"
  GITC "$R" add -A >/dev/null && GITC "$R" commit -qm "planted"
  expect_red "diff: cluster $i planted in added lines" "cluster-$i-" 1 run_in "$R" bash "$CHECKER" --diff "$BASE"
done

# the single-token variants must be rejected as new lines too
R=$(new_repo diffbad4b) || exit 2
BASE=$(git -C "$R" rev-parse HEAD)
printf '%s\n' "$V4B" >> "$R/notes.md"
GITC "$R" add -A >/dev/null && GITC "$R" commit -qm "planted"
expect_red "diff: cluster 4 fixed phrases alone in added lines" "cluster-4-custody" 1 \
  run_in "$R" bash "$CHECKER" --diff "$BASE"

R=$(new_repo diffbad5b) || exit 2
BASE=$(git -C "$R" rev-parse HEAD)
printf '%s\n' "$V5B" >> "$R/notes.md"
GITC "$R" add -A >/dev/null && GITC "$R" commit -qm "planted"
expect_red "diff: cluster 5 adjective alone in added lines" "cluster-5-retired" 1 \
  run_in "$R" bash "$CHECKER" --diff "$BASE"

# the three canonical Wrong sentences must also be rejected as NEW lines anywhere in the tree,
# not only on the named trust surfaces
i=0
for W in "$W1" "$W2" "$W3"; do
  i=$((i + 1))
  R=$(new_repo "diffgrammar$i") || exit 2
  BASE=$(git -C "$R" rev-parse HEAD)
  printf '%s\n' "$W" >> "$R/notes.md"
  GITC "$R" add -A >/dev/null && GITC "$R" commit -qm "planted"
  expect_red "diff: custody-grammar Wrong sentence $i in added lines" "cluster-4-custody" 1 \
    run_in "$R" bash "$CHECKER" --diff "$BASE"
done

# and the carve-outs must survive the diff layer too, where every added line is inspected
i=0
for G in "$G_NEG" "$G_RUNS" "$G_PAST"; do
  i=$((i + 1))
  R=$(new_repo "diffgreen$i") || exit 2
  BASE=$(git -C "$R" rev-parse HEAD)
  printf '%s\n' "$G" >> "$R/notes.md"
  GITC "$R" add -A >/dev/null && GITC "$R" commit -qm "honest line"
  expect_green "diff: carve-out $i stays green in added lines" run_in "$R" bash "$CHECKER" --diff "$BASE"
done

# an added allowlisted line stays green in the diff layer too
R=$(new_repo diffallowed) || exit 2
BASE=$(git -C "$R" rev-parse HEAD)
printf '    %s\n' "$ALLOWED" >> "$R/notes.md"
GITC "$R" add -A >/dev/null && GITC "$R" commit -qm "allowlisted"
expect_green "diff: allowlisted line passes" run_in "$R" bash "$CHECKER" --diff "$BASE"

# local mode (no base): a staged violation must go red
R=$(new_repo diffstaged) || exit 2
printf '%s\n' "$V1" >> "$R/notes.md"
GITC "$R" add -A >/dev/null
expect_red "diff: staged violation, local mode" "cluster-1-chance" 1 run_in "$R" bash "$CHECKER" --diff

# ---- layer B: NON-VACUITY: no git repo / no usable base must be CANNOT VERIFY ---------------------
mkdir -p "$WORK/nogit"
expect_red "diff: not a git repository" "CANNOT VERIFY" 2 run_in "$WORK/nogit" bash "$CHECKER" --diff
R=$(new_repo badbase) || exit 2
expect_red "diff: unreachable base on a single-commit repo" "CANNOT VERIFY" 2 \
  run_in "$R" bash "$CHECKER" --diff aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa

# ---- layer B: NON-VACUITY: the two shapes of "I read nothing and called it clean" ---------------
# Both of these printed a pass before iter-03, and one of them shipped: a recorded run of this
# gate is two lines long, "OK [diff layer]: no added lines to inspect." and "BANNED-VOCAB GATE:
# clean.", produced by a run that had inspected zero lines.
#
# (1) An unreachable base used to fall through to HEAD~1. On a repo with a second commit the
#     fallback SUCCEEDS, so the gate graded a range nobody asked for and reported OK on it.
#     The fixture is built so the fallback would be green, which is exactly what makes the
#     old behaviour a false pass rather than a lucky catch.
R=$(new_repo badbase_but_head1_exists) || exit 2
printf 'a second clean line about redeem scripts\n' >> "$R/notes.md"
GITC "$R" add -A >/dev/null && GITC "$R" commit -qm "clean second commit"
expect_red "diff: an unreachable base is never silently swapped for another range" "CANNOT VERIFY" 2 \
  run_in "$R" bash "$CHECKER" --diff aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa

# (2) Local mode on a clean tree: nothing staged, nothing unstaged. There IS a forward change
#     to read (the last commit), so the layer reads it and NAMES it, rather than printing a
#     pass over zero lines.
R=$(new_repo cleantree_lastcommit) || exit 2
printf 'another clean line about redeem scripts\n' >> "$R/notes.md"
GITC "$R" add -A >/dev/null && GITC "$R" commit -qm "clean addition"
expect_green "diff: clean tree grades the last commit" run_in "$R" bash "$CHECKER" --diff
OUT=$( (cd "$R" && bash "$CHECKER" --diff) 2>&1 )
CASES=$((CASES + 1))
if printf '%s' "$OUT" | grep -qF "HEAD~1 HEAD"; then
  echo "ok   [diff: the clean-tree run names the range it actually read]: green"
else
  echo "FAIL [diff: the clean-tree run names the range it actually read]: the output never said"
  echo "             which range it inspected, which is how a run that read nothing passed."
  printf '%s\n' "$OUT" | sed 's/^/             | /'
  FAILURES=$((FAILURES + 1))
fi

# and that fallback must be NON-VACUOUS: a violation in the last commit is caught with a
# clean tree, or it is just a longer way of reading nothing.
R=$(new_repo cleantree_lastcommit_bad) || exit 2
printf '%s\n' "$V1" >> "$R/notes.md"
GITC "$R" add -A >/dev/null && GITC "$R" commit -qm "planted"
expect_red "diff: a violation in the last commit is caught on a clean tree" "cluster-1-chance" 1 \
  run_in "$R" bash "$CHECKER" --diff

# (3) Nothing staged, nothing unstaged, and no previous commit: there is genuinely nothing to
#     read, and that must be CANNOT VERIFY rather than a pass.
R=$(new_repo cleantree_nohistory) || exit 2
expect_red "diff: clean tree with no HEAD~1 reads nothing and refuses to pass" "CANNOT VERIFY" 2 \
  run_in "$R" bash "$CHECKER" --diff

# (4) A base that IS reachable but identical to HEAD is an empty range: same refusal, different
#     cause, and the one an over-eager CI base computation would produce.
R=$(new_repo emptyrange) || exit 2
BASE=$(git -C "$R" rev-parse HEAD)
expect_red "diff: a base identical to HEAD is an empty range, not a pass" "CANNOT VERIFY" 2 \
  run_in "$R" bash "$CHECKER" --diff "$BASE"

# (5) The other side of that line, and it must NOT be a refusal: the range holds a real change,
#     but every added line is in the two paths this gate excludes by pathspec (its own source and
#     this file). Refusing here would redden CI for anyone editing the gate, and a gate that
#     reddens on the truth gets switched off. It passes, and it says which case it was.
R=$(new_repo excluded_only) || exit 2
BASE=$(git -C "$R" rev-parse HEAD)
mkdir -p "$R/scripts"
printf 'a line in the gate itself\n' > "$R/scripts/check-banned-vocab.sh"
GITC "$R" add -A >/dev/null && GITC "$R" commit -qm "edit the gate only"
expect_green "diff: a change confined to the excluded paths passes" run_in "$R" bash "$CHECKER" --diff "$BASE"
OUT=$( (cd "$R" && bash "$CHECKER" --diff "$BASE") 2>&1 )
CASES=$((CASES + 1))
if printf '%s' "$OUT" | grep -qF "adds no line this layer can read"; then
  echo "ok   [diff: the excluded-only run says why it read nothing]: green"
else
  echo "FAIL [diff: the excluded-only run says why it read nothing]: it passed without"
  echo "             distinguishing itself from a run that inspected a real change."
  printf '%s\n' "$OUT" | sed 's/^/             | /'
  FAILURES=$((FAILURES + 1))
fi

# ---- verdict --------------------------------------------------------------------------------------
echo
if [ "$FAILURES" != "0" ]; then
  echo "SELFTEST: FAIL ($FAILURES of $CASES cases behaved wrongly)."
  echo "          Until this passes, nothing the banned-vocab gate says can be trusted."
  exit 1
fi
echo "SELFTEST: PASS ($CASES cases: green on good worlds, red per cluster in both layers, red on"
echo "          all three canonical custody-grammar Wrong sentences in both layers, green on the"
echo "          negation / platform-runs / past-tense / financial-verb carve-outs and on"
echo "          allowlisted lines, red in BOTH directions on each ratcheted file, and CANNOT"
echo "          VERIFY when a surface, a ratcheted file, or the diff base is gone, when a named"
echo "          base is unreachable, and when the diff layer ends up with nothing to read)."
exit 0
