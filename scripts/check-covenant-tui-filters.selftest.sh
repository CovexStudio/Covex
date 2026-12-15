#!/usr/bin/env bash
# check-covenant-tui-filters.selftest.sh - prove the TUI filter gate can go red.
#
# AGENTS.md rule 6: a gate is not trusted until you have watched it fail. This builds
# synthetic kits that carry each defect the gate exists to catch and demands the matching
# exit code, plus a healthy kit that must pass. Runs against fixtures in a temp dir, so it
# never touches the real covenant/ folder.

set -uo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
GATE="${HERE}/check-covenant-tui-filters.sh"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

pass=0
failures=0

expect() {
  local want="$1" name="$2" dir="$3" listing="${4:-}"
  local out rc
  out="$(COVEX_COVENANT_DIR="$dir" COVEX_TUI_CARGO_LIST_FILE="$listing" bash "$GATE" 2>&1)"; rc=$?
  if [ "$rc" -eq "$want" ]; then
    printf 'ok     %-46s exit %s\n' "$name" "$rc"
    pass=$((pass + 1))
  else
    printf 'NOT OK %-46s wanted exit %s, got %s\n' "$name" "$want" "$rc"
    printf '%s\n' "$out" | sed 's/^/         | /'
    failures=$((failures + 1))
  fi
}

# Build a kit fixture: $1 = dir, $2 = filters (newline separated), $3 = test fn names.
# NAMES is emitted index-aligned with FILTERS (one label per filter), because the gate now
# fails a length skew on purpose; the skew fixtures below build their menus by hand.
make_kit() {
  local dir="$1" filters="$2" fns="$3"
  mkdir -p "$dir"
  {
    printf '#!/usr/bin/env bash\nNAMES=(\n'
    while IFS= read -r f; do [ -n "$f" ] && printf '    "label for %s"\n' "$f"; done <<<"$filters"
    printf ')\nFILTERS=(\n'
    while IFS= read -r f; do [ -n "$f" ] && printf '    "%s"\n' "$f"; done <<<"$filters"
    printf ')\n'
  } > "$dir/tui.sh"
  {
    printf '// fixture\n'
    while IFS= read -r fn; do
      [ -n "$fn" ] && printf '#[tokio::test]\n#[ignore]\nasync fn %s() {}\n' "$fn"
    done <<<"$fns"
  } > "$dir/onchain_fixture.rs"
}

# --- healthy kit: exact names, and prefix names (cargo matches on substring) -------------
make_kit "$TMP/good" \
  "$(printf 'mainnet_covenant_htlc\nmainnet_covenant_timelock\n')" \
  "$(printf 'mainnet_covenant_htlc_forged_reject_then_claim\nmainnet_covenant_timelock\n')"
expect 0 "healthy kit passes" "$TMP/good"

# --- the defect this gate exists for: a renamed test leaves the menu pointing at nothing --
make_kit "$TMP/orphan" \
  "$(printf 'mainnet_covenant_htlc\nmainnet_covenant_binary_bet\n')" \
  "$(printf 'mainnet_covenant_htlc\nmainnet_covenant_binary_select\n')"
expect 1 "renamed test leaves an orphan filter" "$TMP/orphan"

# --- every filter orphaned (whole kit renamed out from under the menu) -------------------
make_kit "$TMP/allorphan" \
  "$(printf 'gone_one\ngone_two\n')" \
  "$(printf 'mainnet_covenant_htlc\n')"
expect 1 "all filters orphaned" "$TMP/allorphan"

# --- cannot-verify shapes must exit 2, never 0 -------------------------------------------
expect 2 "absent covenant dir is UNVERIFIED" "$TMP/does-not-exist"

mkdir -p "$TMP/nomenu" && printf '// fixture\nasync fn mainnet_covenant_htlc() {}\n' > "$TMP/nomenu/onchain_fixture.rs"
expect 2 "missing tui.sh is UNVERIFIED" "$TMP/nomenu"

mkdir -p "$TMP/nosrc" && printf 'FILTERS=(\n    "mainnet_covenant_htlc"\n)\n' > "$TMP/nosrc/tui.sh"
expect 2 "no .rs sources is UNVERIFIED" "$TMP/nosrc"

mkdir -p "$TMP/nofilters"
printf '#!/usr/bin/env bash\n# menu format changed, no FILTERS array\n' > "$TMP/nofilters/tui.sh"
printf '// fixture\nasync fn mainnet_covenant_htlc() {}\n' > "$TMP/nofilters/onchain_fixture.rs"
expect 2 "unparsable menu is UNVERIFIED" "$TMP/nofilters"

# --- a filter invoked DIRECTLY, outside the FILTERS array, is still graded -----------------
# The real tui.sh reaches mainnet_covenant_recover through its [s] action rather than the
# menu array. An array-only gate ignored it, leaving the stranded-funds recovery path free to
# rot into a filter that matches nothing.
make_kit "$TMP/direct" \
  "$(printf 'mainnet_covenant_htlc\n')" \
  "$(printf 'mainnet_covenant_htlc\nmainnet_covenant_recover_sweep\n')"
printf 'bash "$RUNNER" --wallet 1 mainnet_covenant_recover\n' >> "$TMP/direct/tui.sh"
expect 0 "directly-invoked filter that resolves passes" "$TMP/direct"

make_kit "$TMP/directorphan" \
  "$(printf 'mainnet_covenant_htlc\n')" \
  "$(printf 'mainnet_covenant_htlc\n')"
printf 'bash "$RUNNER" --wallet 1 mainnet_covenant_recover\n' >> "$TMP/directorphan/tui.sh"
expect 1 "directly-invoked filter that resolves to nothing FAILS" "$TMP/directorphan"

# --- NAMES/FILTERS length skew: the wrong-test-under-a-right-label defect ------------------
# Selection indexes two parallel arrays; if they skew, every entry after the skew point runs
# a test other than the one its label names. Both directions must be red.
mkdir -p "$TMP/skew-more-names"
printf '#!/usr/bin/env bash\nNAMES=(\n    "one"\n    "two"\n    "three"\n)\nFILTERS=(\n    "mainnet_covenant_htlc"\n    "mainnet_covenant_timelock"\n)\n' > "$TMP/skew-more-names/tui.sh"
printf '// fixture\nasync fn mainnet_covenant_htlc() {}\nasync fn mainnet_covenant_timelock() {}\n' > "$TMP/skew-more-names/onchain_fixture.rs"
expect 1 "NAMES longer than FILTERS is a FAIL" "$TMP/skew-more-names"

mkdir -p "$TMP/skew-more-filters"
printf '#!/usr/bin/env bash\nNAMES=(\n    "one"\n)\nFILTERS=(\n    "mainnet_covenant_htlc"\n    "mainnet_covenant_timelock"\n)\n' > "$TMP/skew-more-filters/tui.sh"
printf '// fixture\nasync fn mainnet_covenant_htlc() {}\nasync fn mainnet_covenant_timelock() {}\n' > "$TMP/skew-more-filters/onchain_fixture.rs"
expect 1 "FILTERS longer than NAMES is a FAIL" "$TMP/skew-more-filters"

# --- registration cross-check against a saved cargo --list ---------------------------------
# Source grep cannot see a missing #[path] hook; only the build's registered-test listing
# can. Promised-but-absent listing is exit 2, an unregistered menu filter is exit 1.
make_kit "$TMP/reg" \
  "$(printf 'mainnet_covenant_htlc\nmainnet_covenant_timelock\n')" \
  "$(printf 'mainnet_covenant_htlc_forged_reject_then_claim\nmainnet_covenant_timelock\n')"
printf 'covenant_builder::hooked::mainnet_covenant_htlc_forged_reject_then_claim: test\ncovenant_builder::hooked::mainnet_covenant_timelock: test\n' > "$TMP/reg-list.txt"
expect 0 "every menu filter registered in the build" "$TMP/reg" "$TMP/reg-list.txt"

printf 'covenant_builder::hooked::mainnet_covenant_htlc_forged_reject_then_claim: test\n' > "$TMP/reg-list-short.txt"
expect 1 "filter in sources but NOT registered FAILS" "$TMP/reg" "$TMP/reg-list-short.txt"

expect 2 "promised listing file missing is UNVERIFIED" "$TMP/reg" "$TMP/no-such-listing.txt"

printf 'this is not cargo list output\n' > "$TMP/reg-list-junk.txt"
expect 2 "listing with no test rows is UNVERIFIED" "$TMP/reg" "$TMP/reg-list-junk.txt"

# --- REGRESSION: a kit path containing spaces ---------------------------------------------
# The first version of the gate word-split "$KIT"/*.rs, so on this repo's real path ("AI Work",
# "Covex Here") every grep looked up a broken fragment, found nothing, and reported all ten
# filters ORPHAN. Every fixture above lives in a space-free temp dir, so all of them passed
# through that bug. This case is the one that would have caught it.
make_kit "$TMP/a spaced dir/kit" \
  "$(printf 'mainnet_covenant_htlc\n')" \
  "$(printf 'mainnet_covenant_htlc_forged_reject_then_claim\n')"
expect 0 "kit under a path with spaces passes" "$TMP/a spaced dir/kit"

make_kit "$TMP/another spaced/kit" \
  "$(printf 'mainnet_covenant_gone\n')" \
  "$(printf 'mainnet_covenant_htlc\n')"
expect 1 "orphan is still caught under a spaced path" "$TMP/another spaced/kit"

printf '\n%s case(s) passed, %s failed\n' "$pass" "$failures"
[ "$failures" -eq 0 ] || { printf 'SELFTEST FAILED - the filter gate is not trustworthy\n'; exit 1; }
printf 'SELFTEST PASSED - the filter gate has been watched failing and passing\n'
exit 0
