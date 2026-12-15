#!/usr/bin/env bash
# Covex honesty gate: the five banned vocabulary clusters from the language policy stay
# off the trust surfaces, and no NEW use of them enters anywhere in the tree.
#
# The clusters (named neutrally below so this gate's own output stays clean):
#   cluster-1-chance      : chance-product nouns (stake products, chance phrasing)
#   cluster-2-market      : market-outcome framing (frames frozen resolver kinds as live)
#   cluster-3-performance : financial-performance promises (nobody enforces them)
#   cluster-4-custody     : custody grammar (the platform as the subject of a money-moving
#                           verb). Until iter-02 this was four fixed phrases, and the policy's
#                           OWN three canonical Wrong sentences all passed it clean. It now
#                           enforces the grammar RULE in three shapes:
#                             4a the platform name + a release/refund/pay/send/transfer verb;
#                             4b the platform name + a hold/keep verb taking a POSITIVE money
#                                object (funds, KAS, keys, balances, deposits, value);
#                             4c the hand-your-money-over phrasing, with words allowed in
#                                between so "<verb> your KAS with <platform>" is caught.
#                           Negated non-custody statements stay legal by construction: the
#                           patterns key on the positive object word and on the verb sitting
#                           IMMEDIATELY after the platform name, so an intervening "never",
#                           "cannot", "does not" or a "no <object>" object breaks the match.
#                           That is why the ~20 shipped "holds no ..." sentences stay green.
#   cluster-5-retired     : the retired outcome-service vocabulary. The service that replayed
#                           a signed log and re-derived a result was deleted outright (no
#                           signing key, no route, a CI gate on its return), so copy that
#                           resurrects it re-tells the platform's one forbidden story. Covers
#                           the re-derivable-outcome adjective, the hyphenated platform-run
#                           and platform-engine formulations, and the PRESENT-TENSE re-derive
#                           verbs. Past tense is deliberately NOT matched: the whitepaper's
#                           honest historical disclosure ("the historical path where ... was
#                           re-derived ... is preserved only on a deferred branch") is the
#                           truth-telling shape, and only a present-tense claim asserts the
#                           service is running today.
#
# THE iter-02 DEFERRAL IS DISCHARGED. frontend/src/pages/CovenantInteractive.jsx was held
# out of TRUST_SURFACES for one round while its trust copy was rewritten, with a written
# promise to add it once the rewrite landed. It landed, and the file is in the list below.
#
# SO IS THE TERMINAL. frontend/src/components/CovexTerminal.jsx was ratcheted at 40 lines,
# all of them in the SilverScript previews Guided mode generates and in the reusability
# prose beside them. The copy was rewritten rather than re-counted: the generated script's
# chance-product identifiers became the covenant words for what they hold, and the prose
# beside them stopped calling the parties by a game noun. The file reached 0, so per the
# rule written below it left RATCHET_SURFACES and joined the zero-tolerance list.
# ONE spelling in that file is deliberately NOT rewritten and never was a hit: the emitted
# ";; PotReturn:" header directive, which backend/src/compiler.rs parse_dsl matches
# literally and silently defaults to 2.0 without. It carries no word boundary, so this
# gate never graded it; renaming it would have mis-compiled every covenant built in
# Guided mode. The reasoning is recorded at the generator and pinned by
# frontend/src/components/__tests__/CovexTerminal.silverscript.potReturn.fix.test.js.
#
# ONE file remains outside zero tolerance, and it is NOT a promise: it is pinned to an
# exact hit count by layer C, so the number can only go down. See RATCHET_SURFACES.
#
# Every pattern is assembled from string fragments (same trick as
# scripts/check-forbidden-names.sh) so this file never contains a banned term verbatim
# and passes its own scan; the diff layer additionally excludes this script and its
# selftest by pathspec, because the exact-line allowlist below must quote approved
# boundary sentences verbatim.
#
# Word-boundary decisions (deliberate, keep them):
#   - the 3-letter stake noun is matched only as a whole word (singular/plural), so
#     "s..t"/"de..t" style containers never trip it;
#   - the 3-letter wager verb likewise, so "..ter"/"alpha..t" never trip it;
#   - the dwelling word is banned only in its chance-product phrasings: "the <word>",
#     "a <word>", "<word> edge|wins|cut". Bare negations like "or <word>," stay legal
#     because the approved Terms boundary copy uses them;
#   - the participants noun is banned in the plural only, so "two-<singular>" phrasing
#     in technical docs stays usable;
#   - the financial-gains noun is banned only in its NOUN shape: a qualifier
#     ("guaranteed", "passive", "monthly", "your", ...) immediately before it, or a
#     number immediately after "... of". The bare plural was banned until iter-03, and
#     that was a false-positive machine: the third-person verb is the single most
#     common word in this repository's own comments ("the backend retur''ns the raw
#     category", "Retur''ns '' when the covenant binds no resolver") and a JSDoc
#     "@retur''ns {string}" tag failed the forward layer on an honest line. A gate that
#     reddens on the truth gets switched off and takes the real findings with it
#     (AGENTS.md rule 6), so the noun sense is what is banned and the selftest pins
#     both directions: "guaranteed <noun>" red, "@<verb> {string}" green;
#   - cluster 4's verb must follow the platform name directly (one optional NON-negating
#     adverb is tolerated, so "<platform> automatically releases" is still caught). Adding
#     a negation adverb to that tolerated list would silently unenforce the whole rule;
#   - cluster 5's platform-run fragment ends at a word boundary, so the extremely common
#     and honest "<platform> runs no ..." / "<platform> runs on Kaspa" stay green while the
#     hyphenated adjective form goes red.
#
# Three layers in one script:
#   A (--tree [DIR])  zero-tolerance scan of the TRUST_SURFACES list, with an exact-line
#                     allowlist (trimmed content) for approved boundary sentences,
#                     approved README negations, and code lines that match backend enum
#                     values rather than display copy. DIR overrides the scan root (the
#                     selftest uses this); default is the repo toplevel.
#   C (--tree [DIR])  runs with A: the ratchet over RATCHET_SURFACES, files that ship
#                     user-visible copy and are not clean yet. Each is pinned to its exact
#                     hit count; more fails, and fewer also fails until the baseline is
#                     lowered.
#   B (--diff [BASE]) forward-only added-lines gate over the WHOLE tree, mirroring
#                     scripts/check-no-emdash.sh's diff mechanics and base resolution,
#                     so nothing new enters anywhere while legacy feature-surface hits
#                     await their owners. The same allowlist applies, so re-indenting an
#                     approved line cannot trip it.
#   (no argument)     all three: tree scan and ratchet over the real repo, then the local
#                     diff form (staged, then unstaged, then the last commit).
#
# Exit codes: 0 pass, 1 violation, 2 cannot verify (no git where git is required, a
# missing trust-surface or ratcheted file, an unreachable diff base, or a diff range that
# holds no change at all). Never let "could not check" look like a pass: every layer names
# what it inspected, and which of those cases it was, before it reports anything.
#
#   scripts/check-banned-vocab.sh
#   scripts/check-banned-vocab.sh --tree [DIR]
#   scripts/check-banned-vocab.sh --diff [BASE]
set -uo pipefail

# ---- the five cluster patterns, fragment-assembled (grep -E -i) --------------------------------
CL1_CHANCE='\b(be''t|be''ts|be''tting|wag''er|wag''ers|wag''ering|od''ds|po''t|po''ts|jackpo''t|jackpo''ts|play''ers|casin''o|casin''os)\b|gam''es? of chance|wi''n big|\b(the|a) hous''e\b|hous''e (edge|wins|cut)'
CL2_MARKET='\bpredic''t(s|ed|ing|ion|ions)?\b|outcom''e market|even''t contract|resolv''es (yes|no)\b'
CL3_QUAL='(guaranteed|expected|projected|promised|passive|monthly|annual|daily|weekly|steady|outsized|high|big|your|our|investor|investment)'
CL3_PERFORMANCE='\b(yiel''d|yiel''ds|ap''y|ear''n|ear''ns|ear''ned|ear''ning|prof''it|prof''its|inves''t|inves''ts|inves''ted|inves''ting|inves''tment|inves''tments|mo''on)\b|passiv''e income|gro''w your kas|\b'"$CL3_QUAL"' +retur''ns\b|\bretur''ns of [0-9]'

# cluster 4, custody grammar. Assembled from three shapes plus the original fixed phrases.
# NAME is the platform name; VERBM the money-moving verbs; ADV the ONLY adverbs tolerated
# between the name and the verb (every one of them is non-negating, deliberately: adding
# "never" or "not" here would unenforce the rule). OBJ is the positive money-object list
# that shape 4b requires, which is what keeps "<name> holds no <object>" green.
CL4_NAME='cove''x'
CL4_ADV='(also |then |now |still |simply |automatically |always |directly )?'
# NOTE ON "pa''id": deliberately ABSENT from the verb list. In this repository it is a
# product adjective, not a verb ("the <name> pa''id flow", "provably pa''id", "pa''id tier",
# "pa''id placement"), so including it fires on honest tier prose. The present-tense forms
# below still catch the shape that actually lies ("<name> pays the winner").
CL4_VERBM='(release|releases|released|releasing|refund|refunds|refunded|refunding|pay|pays|paying|send|sends|sent|sending|transfer|transfers|transferred|transferring|disburse|disburses|disbursed|disbursing|withdraw|withdraws|withdrew|move|moves|moved|moving|settle|settles|settled)\b'
CL4_VERBH='(hold|holds|held|holding|keep|keeps|kept|keeping|custody of|takes custody|escrow|escrows)\b'
CL4_DET='( your| the| a| its| their| user| users.| customer| client| all)? *'
CL4_OBJ='(fund|funds|kas|money|coin|coins|balance|balances|deposit|deposits|key|keys|seed|value|asset|assets|payout|payouts)\b'
CL4_HANDOVER='\b(deposi''t|send|transfer|hand|entrust|lodge)(s|ed|ing)?\b[^.;:]{0,40}with '"$CL4_NAME"
# The original four fixed phrases, kept verbatim. NOTE: the ''-concatenation trick only
# assembles inside SINGLE quotes. Writing these fragments into a double-quoted string leaves
# two literal apostrophes in the pattern and silently unenforces every phrase in it, which is
# precisely the "gate rots into decoration" failure this repository has been bitten by. The
# selftest plants each phrase and demands red, so the mistake cannot survive a run.
CL4_FIXED='\bw''e hold\b|\bw''e release\b|\bw''e refund\b|escro''w agent|truste''d third party'
CL4_CUSTODY="\\b${CL4_NAME} ${CL4_ADV}${CL4_VERBM}|\\b${CL4_NAME} ${CL4_ADV}${CL4_VERBH}${CL4_DET}${CL4_OBJ}|${CL4_HANDOVER}|${CL4_FIXED}"

# cluster 5, the retired outcome service. The hyphen/space forms of "<name>-run" and
# "<name> engine", the re-derivable adjective, and the PRESENT-TENSE re-derive verbs only
# (past tense is the honest historical-disclosure shape and stays legal, see the header).
# Same single-quote rule as above for the adjective fragment.
CL5_ADJ='recompu''table'
CL5_RETIRED="${CL5_ADJ}|\\b${CL4_NAME}[-[:space:]]run\\b|\\b${CL4_NAME}[-[:space:]]engine|\\b${CL4_NAME} re-?(derives|computes)\\b|(engine|service|referee) run by ${CL4_NAME}"

CLUSTERS="cluster-1-chance cluster-2-market cluster-3-performance cluster-4-custody cluster-5-retired"
pattern_for() {
  case "$1" in
    cluster-1-chance)      printf '%s' "$CL1_CHANCE" ;;
    cluster-2-market)      printf '%s' "$CL2_MARKET" ;;
    cluster-3-performance) printf '%s' "$CL3_PERFORMANCE" ;;
    cluster-4-custody)     printf '%s' "$CL4_CUSTODY" ;;
    cluster-5-retired)     printf '%s' "$CL5_RETIRED" ;;
  esac
}

# ---- the trust surfaces (layer A scans exactly these, zero tolerance) --------------------------
# Scope rule, applied in iter-03 and kept: a file belongs here if it renders user-visible
# copy on a surface the product photographs (the covenant explorer and its hero, a covenant
# page, the Studio editor, the covenant terminal, treasury, recovery, pricing), or states
# what enforces a covenant. Until iter-03 the list was 14 hand-picked files, and the round
# that landed this gate simultaneously added nine lines carrying a banned cluster-1 word to
# frontend/src/components/SilverTerminal.jsx, which the gate's own pattern rejects and which
# the gate never opened. A list shorter than the site is a gate that grades the wrong thing.
TRUST_SURFACES="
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
"

# ---- layer C: the ratchet (files that ship user-visible copy and are NOT clean yet) ------------
# One surface is left. frontend/src/lib/puckConfig.jsx is the Studio's block registry, and
# its rendered copy IS clean now: the block defaults, the starter layouts and the CTA
# option labels were rewritten, and the one starter keyed on the retired term was renamed.
#
# The three lines still counted are NOT copy. They are identifiers in contracts this file
# only reads, and rewriting them here would rename a field on one side of a contract and
# nowhere else:
#
#   line ~20   the module header, which enumerates the live.* metadata mirrors a block may
#              read, one of which is the per-side multiplier field;
#   line ~1024 the OddsBar block reading that same field off `metadata.live`;
#              pages/CovenantInteractive.jsx WRITES it, and the lines that write it are in
#              this gate's exact-line allowlist under group (d) for exactly this reason:
#              it is a field in the covenant metadata contract and a template token name,
#              shared with the backend and with already-published creator pages. Renaming
#              it is a data-model change with its own audience, not a copy change.
#   line ~1416 matchTemplate's substring list, whose entries are the BACKEND's own
#              covenant_type strings. The frontend has to recognise what the backend
#              serves in order to pick an honest layout for it; the template's id and
#              every word it renders were renamed, and only the match list still carries
#              the raw wire values.
#
# They are NOT moved into the allowlist. An allowlist entry stops being counted and stops
# being read; the ratchet keeps the exact number visible on every run, so the day the
# metadata field is renamed this number has to move with it.
#
# The pin works in both directions. More hits than the baseline fails (a new banned line
# landed). FEWER hits than the baseline also fails, with the new number printed, so the
# only way to keep this gate green while improving the file is to lower its baseline in
# the same commit. The number can only go down. When it reaches 0 the file moves into
# TRUST_SURFACES above and leaves this list, which is what CovexTerminal.jsx just did.
#
# To see the lines behind this number at any time, including after an edit to the file,
# run `scripts/check-banned-vocab.sh --tree`: a count that no longer matches prints the
# full inventory.
RATCHET_SURFACES="
frontend/src/lib/puckConfig.jsx:RATCHET_PUCKCONFIG
"
RATCHET_PUCKCONFIG=2

# ---- exact-line allowlist (content compared after trimming whitespace) -------------------------
# Every entry is an EXACT line, never a pattern: an allowlist that takes patterns is a second
# gate nobody reviews. Four groups, each justified:
#   (a) Terms.jsx boundary + disclaimer sentences: approved legal negations. They say what
#       Covex is NOT and what the Service does NOT offer; the language policy approves them.
#       Refreshed 2026-08-12 when the final v1.0 Terms landed: the entries quote the
#       published sentences verbatim (the prohibited-content and acceptable-use clauses that
#       BAN chance and market products, and the disclaimers that DENY investment framing),
#       and the entries quoting the retired bracketed draft were pruned so they cannot
#       greenlight a reintroduction.
#   (b) README launch-scope negations: the MVP-scope and out-of-scope statements.
#   (c) Code lines matching backend enum values / category regexes, not display copy. The
#       frontend must recognize the backend's covenant_type strings to label them honestly.
#       Added in iter-03 when the surface list widened: the Explorer category icon map and
#       category filter groups, the two reality-kind category regexes in HonestLimits.jsx
#       and OnChainLockSection.jsx, and the TemplateLibrary relabel map, whose LEFT side is
#       the backend's raw category and whose right side is the honest label shown instead.
#   (d) The per-side metadata field name on a conditional-outcome leg
#       (CovenantInteractive.jsx, CovenantStudio.jsx). It is a field in the covenant
#       metadata contract and a template token name, shared with the backend and with
#       published creator pages; renaming it is a data-model change, not a copy change, and
#       it is not a rendered word. Each allowlisted line is an identifier or a comment
#       naming that identifier. If any of these ever becomes a sentence a visitor reads,
#       the line changes and the allowlist stops matching it, which is the point of
#       exact-line matching.
ALLOWFILE=$(mktemp 2>/dev/null) || { echo "CANNOT VERIFY: mktemp is unavailable"; exit 2; }
trap 'rm -f "$ALLOWFILE"' EXIT
cat > "$ALLOWFILE" <<'ALLOW'
outcomes, set odds, run a house, act as counterparty, or take a cut. A covenant does exactly
confirmed (your non-waivable statutory rights are unaffected), are not an investment, and
transfer crypto-assets on behalf of anyone; does not provide investment advice, portfolio
The Service does not transfer crypto-assets on behalf of anyone; does not provide investment advice, portfolio
Nothing in the Service is financial, investment, tax, accounting, or legal advice, and
crypto-asset as an investment. The value of KAS and other crypto-assets can go down as well
features). A tier is not an investment, confers no ownership, profit share, or expectation of
A tier is not an investment, confers no ownership, profit share, or expectation of
incites violence or hatred; promotes or operates gambling, betting, prediction markets, or
games of chance; offers, promotes, or facilitates regulated financial products or services
(including securities offerings, derivatives, lending, or collective investment) in any
prediction-market product; the Service ships no such surfaces and paying does not enable
or prediction-market product; the Service ships no such surfaces and paying does not enable
punitive damages, or for loss of profits, revenue, data, goodwill, or opportunity;
> **MVP scope: chain-enforced covenants only.** The launch build ships the covenant primitives Kaspa consensus enforces on its own, and the escrow, insurance, auction, vesting and treasury style templates built out of them. It ships **no gambling, no derivatives, no prediction markets and no games**. Those surfaces exist in history and are preserved on the `feature/deferred` branch; they are not registered in the live router, and `scripts/check-mvp-exclusions.sh` fails the build if a deferred route, module or router merge reappears. Read any mention of a deferred surface below as history, never as something you can use today.
- **Conditional-outcome covenants** (`binary_oracle_select`): the funds genuinely sit on-chain, but the real-world fact is never attested by Covex. You connect or create an external resolver (provider-agnostic, self-hostable); the chain enforces blake2b(revealed_secret) plus a timelock refund. The honest target for richer outcomes is k-of-n independent resolver signers. Resolver-attested for resolution, never on-chain. **Prediction and event markets are out of MVP scope**, so this primitive ships as a builder capability, not as a market product.
- **Scope, plainly.** The launch build offers no gambling, no derivatives, no prediction or event markets, and no games. It offers covenant primitives that Kaspa consensus enforces, and templates built from them. What a third party chooses to express with a general-purpose covenant is theirs, not a Covex product.
if (!explicitReality && (covenant?.covenant_type === 'prediction-market' || isMarketLeg(covenant))) {
if (/oracle|chess|turn_timer|range|merkle|game|predict/.test(cat)) {
if (covenant?.covenant_type === 'prediction-market' || isMarketLeg(covenant)) return 'market';
if (/oracle|chess|turn_timer|range|merkle|game|predict/.test(cat)) return 'oracle-attested';
predictive: TrendingUp, prediction: TrendingUp,
'Yield & Compounding', 'Custom Logic'];
{ group: 'DeFi and governance', categories: ['DeFi', 'Yield & Compounding', 'Governance & DAO', 'Oracle', 'Flash Covenants', 'Community Pools', 'Custom Logic', 'General'] },
if ((circuit && circuit !== 'none') || /oracle|turn_timer|range|merkle|predict/.test(cat)) return 'oracle-attested';
if ((circuit && circuit !== 'none') || /oracle|chess|turn_timer|range|merkle|game|predict/.test(cat)) return 'oracle-attested';
'Prediction & Markets': 'Conditional Outcomes',
// {{tokens}} and as structured metadata (live.actions / live.pool / live.odds) that
// an invented number. Per-side pool / odds and event times only appear when the
// Odds: the honest NET winner multiplier from current stakes, matching the canonical
const odds = hasSides
odds,
// Flat token mirrors so {{tokens}} bind in any text field. Per-side pool / odds
// odds_* are the same honest net multiplier as live.odds.
odds: hasSides ? { yes: winMult(poolA, poolB), no: winMult(poolB, poolA), basis: haveFees ? 'net-after-fee-rebate' : 'gross-before-fees' } : {},
ALLOW

# Filter grep rows on stdin down to the ones whose CONTENT is not allowlisted, printing the
# row unchanged. $1 is an ERE for the row prefix to drop before comparing ("file:line:" for
# layer A, "line:" for layer C, empty for layer B, which already has bare content).
#
# One awk, not one grep per line: the shell loop this replaces spawned a process per matched
# row, and with the iter-03 surface list that was tens of thousands of processes across the
# selftest's fixtures, which on a Windows checkout took this gate from seconds to minutes. A
# gate slow enough to be skipped locally is a gate that stops being run.
filter_rows() {
  awk -v allow="$ALLOWFILE" -v strip="${1:-}" '
    function trim(s) { sub(/^[ \t\r]+/, "", s); sub(/[ \t\r]+$/, "", s); return s }
    BEGIN { while ((getline l < allow) > 0) { l = trim(l); if (l != "") A[l] = 1 } }
    {
      c = $0
      if (strip != "") sub(strip, "", c)
      t = trim(c)
      if (t != "" && !(t in A)) print $0
    }
  '
}

FAIL=0

# ---- layer A: tree scan of the trust surfaces --------------------------------------------------
run_tree() {
  local root="$1" f cluster pattern raw content hits
  for f in $TRUST_SURFACES; do
    if [ ! -f "$root/$f" ]; then
      echo "CANNOT VERIFY: trust surface $f is missing under $root, so the tree scan graded"
      echo "an incomplete set. A renamed or deleted surface must update this gate's list."
      exit 2
    fi
  done
  for cluster in $CLUSTERS; do
    pattern=$(pattern_for "$cluster")
    raw=$(cd "$root" && grep -niE "$pattern" -- $TRUST_SURFACES 2>/dev/null | tr -d '\r' || true)
    [ -z "$raw" ] && continue
    # strip "file:line:" for the allowlist compare, but report the full row on failure
    hits=$(printf '%s\n' "$raw" | filter_rows '^[^:]+:[0-9]+:')
    if [ -n "$hits" ]; then
      echo "FAIL [$cluster] on a trust surface (zero tolerance, allowlist is exact-line):"
      printf '%s\n' "$hits" | head -30
      FAIL=1
    fi
  done
}

# ---- layer C: the ratchet over surfaces that are not clean yet ----------------------------------
# Prints "line:content" for every non-allowlisted hit in ONE file, across all clusters, one
# row per source line (a line matching two clusters is still one line).
ratchet_hits() {
  local root="$1" f="$2" cluster pattern
  for cluster in $CLUSTERS; do
    pattern=$(pattern_for "$cluster")
    (cd "$root" && grep -niE "$pattern" -- "$f" 2>/dev/null | tr -d '\r' || true)
  done | sort -t: -k1,1n -u | filter_rows '^[0-9]+:'
}

run_ratchet() {
  local root="$1" entry f var want got hits
  for entry in $RATCHET_SURFACES; do
    f="${entry%%:*}"; var="${entry##*:}"
    if [ ! -f "$root/$f" ]; then
      echo "CANNOT VERIFY: ratcheted surface $f is missing under $root, so its baseline could"
      echo "not be graded. A renamed or deleted surface must update this gate's list."
      exit 2
    fi
    eval "want=\${$var}"
    hits=$(ratchet_hits "$root" "$f")
    got=$(printf '%s' "$hits" | grep -c . || true)
    if [ "$got" -gt "$want" ]; then
      echo "FAIL [ratchet] $f: $got banned line(s), baseline $want. A NEW one landed here."
      printf '%s\n' "$hits" | head -30
      FAIL=1
    elif [ "$got" -lt "$want" ]; then
      echo "FAIL [ratchet] $f: $got banned line(s), baseline $want. The baseline is stale."
      echo "Set $var=$got in scripts/check-banned-vocab.sh in the same commit, so the count"
      echo "can never drift back up. At 0, move the file into TRUST_SURFACES."
      FAIL=1
    else
      echo "OK [ratchet] $f: $got known banned line(s), unchanged."
    fi
  done
}

# ---- layer B: forward-only added-lines gate over the whole tree --------------------------------
# Mirrors scripts/check-no-emdash.sh: CI mode diffs <base>...HEAD, local mode inspects
# staged changes falling back to the working tree. Excludes this gate and its selftest,
# whose allowlist/selftest fixtures must quote approved sentences verbatim.
#
# EVERY exit from this layer names the range it read and how many added lines it saw. Until
# iter-03 two shapes of "I read nothing" printed "OK [diff layer]: no added lines to inspect"
# and let the gate close with "clean": an unreachable base silently fell through to HEAD~1,
# and a clean working tree in local mode produced an empty diff. Both are AGENTS.md rule 7
# violations, and the second one shipped: a recorded run of this gate is two lines long,
# "OK [diff layer]: no added lines to inspect." then "BANNED-VOCAB GATE: clean." It had
# graded zero lines, and it looked exactly like a pass.
#
# The line the distinction is drawn on is whether the RANGE held a change at all, which is
# not the same question as whether there were lines to grade:
#   - the range holds nothing (an unreachable or identical base, an empty commit, a clean
#     tree with no history): the layer had no input. CANNOT VERIFY, exit 2.
#   - the range holds a change, but no added line survives (a pure deletion, or a commit
#     touching only this gate and its selftest, which are excluded by pathspec because the
#     allowlist below must quote approved sentences verbatim): the layer read the change and
#     there was honestly nothing in it to grade. That is a pass, and it says which case it
#     was, because a gate that reddens on the truth gets switched off.
# EXCL is the pathspec; ALL is the same range WITHOUT it, and exists only to tell those two
# apart.
EXCL1=':!scripts/check-banned-vocab.sh'
EXCL2=':!scripts/check-banned-vocab.selftest.sh'
ALL=""
DIFF=""
try_range() { # <git diff args...>; sets ALL and DIFF, returns 1 if the range is unusable
  ALL=$(git diff "$@" 2>/dev/null) || return 1
  DIFF=$(git diff "$@" -- . "$EXCL1" "$EXCL2" 2>/dev/null) || return 1
  return 0
}

run_diff() {
  local base="$1" added cluster pattern hits n range
  if [ -n "$base" ] && [ "$base" != "0000000000000000000000000000000000000000" ]; then
    # A named base is a promise about WHAT is graded. If it cannot be resolved, refuse:
    # never substitute a different range and then report on it as though it were the one
    # asked for. The two-dot form stays as a fallback because a shallow CI checkout can
    # have the base commit without a merge base.
    if try_range "$base...HEAD"; then
      range="$base...HEAD"
    elif try_range "$base" HEAD; then
      range="$base HEAD (no merge base available, shallow checkout)"
    else
      echo "CANNOT VERIFY: diff base '$base' is not reachable here, so the forward gate graded"
      echo "nothing. It will NOT fall back to another range: a gate that silently grades a"
      echo "different change than the one it was handed is worse than one that refuses."
      exit 2
    fi
  else
    try_range --cached || {
      echo "CANNOT VERIFY: git diff failed, so the forward gate graded nothing."
      exit 2
    }
    range="staged changes"
    if [ -z "$ALL" ]; then
      try_range
      range="the unstaged working tree"
    fi
    if [ -z "$ALL" ]; then
      # Nothing staged and nothing unstaged. There IS still a forward change to grade here,
      # the last commit, and on a clean tree that is exactly what a local run should read.
      # Name the range so nobody mistakes it for the range CI uses.
      if try_range HEAD~1 HEAD; then
        range="HEAD~1 HEAD (nothing staged or unstaged, so the last commit is what exists to grade)"
      else
        echo "CANNOT VERIFY: the working tree is clean and there is no HEAD~1, so the forward"
        echo "gate had nothing to read. It graded nothing and does not report a pass."
        exit 2
      fi
    fi
  fi
  if [ -z "$ALL" ]; then
    echo "CANNOT VERIFY [diff layer]: $range holds no change at all, so this layer had no input"
    echo "to read. A check that could not observe what it grades exits 2 and never looks like a"
    echo "pass (AGENTS.md rule 7)."
    exit 2
  fi
  added=$(printf '%s\n' "$DIFF" | grep -E '^\+([^+]|$)' | sed 's/^+//' | tr -d '\r' || true)
  n=$(printf '%s' "$added" | grep -c . || true)
  if [ "$n" -eq 0 ]; then
    echo "OK [diff layer]: $range holds a change, but it adds no line this layer can read"
    echo "(deletions only, and/or only the two paths excluded by pathspec: this gate and its"
    echo "selftest). The range was read; there was nothing in it to grade."
    return 0
  fi
  for cluster in $CLUSTERS; do
    pattern=$(pattern_for "$cluster")
    hits=$(printf '%s\n' "$added" | grep -iE "$pattern" | filter_rows '' || true)
    if [ -n "$hits" ]; then
      echo "FAIL [$cluster] in ADDED lines (forward-only gate over the whole tree):"
      printf '%s\n' "$hits" | head -30
      FAIL=1
    fi
  done
  echo "OK [diff layer]: $n added line(s) inspected over $range."
}

# ---- mode dispatch ------------------------------------------------------------------------------
MODE="${1:-all}"
case "$MODE" in
  --tree)
    ROOT="${2:-}"
    if [ -z "$ROOT" ]; then
      ROOT=$(git rev-parse --show-toplevel 2>/dev/null) || {
        echo "CANNOT VERIFY: not inside a git repository and no --tree DIR given."
        exit 2
      }
    fi
    run_tree "$ROOT"
    run_ratchet "$ROOT"
    ;;
  --diff)
    cd "$(git rev-parse --show-toplevel 2>/dev/null)" 2>/dev/null || {
      echo "CANNOT VERIFY: not inside a git repository, so the diff layer graded nothing."
      exit 2
    }
    run_diff "${2:-}"
    ;;
  all)
    ROOT=$(git rev-parse --show-toplevel 2>/dev/null) || {
      echo "CANNOT VERIFY: not inside a git repository."
      exit 2
    }
    cd "$ROOT" || exit 2
    run_tree "$ROOT"
    run_ratchet "$ROOT"
    run_diff ""
    ;;
  *)
    echo "usage: $0 [--tree [DIR] | --diff [BASE]]"
    exit 2
    ;;
esac

if [ "$FAIL" -ne 0 ]; then
  echo "BANNED-VOCAB GATE: FAIL. Rewrite with the language policy's safe vocabulary"
  echo "(covenant, redeem script, lock, redeem, settle, enforce, disclose, fail closed);"
  echo "the covenant releases, the wallet redeems, Covex indexes."
  exit 1
fi
echo "BANNED-VOCAB GATE: clean."
exit 0
