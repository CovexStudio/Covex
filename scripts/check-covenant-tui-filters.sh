#!/usr/bin/env bash
# check-covenant-tui-filters.sh - every filter the covenant TUI offers must name a real test.
#
# WHY THIS EXISTS. `cargo test --release <filter>` exits 0 when the filter matches NOTHING:
# it prints "0 passed" and returns success. covenant/tui.sh drives exactly that command, so a
# filter that stops matching - a renamed test, a deleted one, a typo in the menu - turns the
# TUI into a machine that reports a successful mainnet covenant run having executed no test at
# all. That is the AGENTS.md rule 7 failure shape (silence indistinguishable from success)
# pointed straight at the one oracle that proves covenants against real consensus with real KAS,
# and it is the oracle every wallet release that touches signing has to pass.
#
# The names really do drift: landing the kit in this repo on 2026-08-16 renamed two tests to
# clear the forbidden-names and banned-vocab gates, and both TUI entries had to move with them.
#
# TWO MORE DEFECT SHAPES this gate catches since the covenant-roster expansion round:
#
#   (a) NAMES/FILTERS length mismatch. tui.sh selects by INDEX into two parallel arrays, so
#       one array growing without the other silently maps a menu label to the WRONG filter
#       (or to nothing) for every entry after the skew point. The menu would still render,
#       the run would still go green, and the operator would have proven a different covenant
#       than the one they picked. A mismatch is a hard fail, not a warning.
#
#   (b) A filter that greps clean against covenant/*.rs sources but is NOT REGISTERED in the
#       release build - the classic cause is an onchain_<kind>.rs committed without its
#       #[path] hook in covenant_builder.rs, which compiles nothing and again hands cargo a
#       filter that matches zero tests. Source grep cannot see that, only the build can, so
#       this check is OPT-IN: set COVEX_TUI_CARGO_LIST_FILE to a file holding the output of
#         cargo test --release --bin covex-backend -- --ignored --list
#       and every menu filter must then match at least one registered test row in it. Unset,
#       the gate says so out loud and grades sources only (never silently).
#
# Exit codes follow the standing repo rule that "cannot verify" is never a pass:
#   0  every filter resolves to a test function (and to a registered test, when the listing
#      is provided), and NAMES/FILTERS are index-aligned
#   1  at least one filter matches no test, or the NAMES/FILTERS lengths differ
#   2  nothing could be graded (kit absent, menu unreadable, zero filters parsed, or a
#      listing file that was promised but is missing or empty)

set -uo pipefail

ROOT="${COVEX_REPO_ROOT:-$(cd "$(dirname "$0")/.." && pwd)}"
KIT="${COVEX_COVENANT_DIR:-$ROOT/covenant}"
TUI="$KIT/tui.sh"

if [ ! -d "$KIT" ]; then
  echo "UNVERIFIED: no covenant/ directory at $KIT - nothing to grade" >&2
  exit 2
fi
if [ ! -r "$TUI" ]; then
  echo "UNVERIFIED: $TUI is missing or unreadable - cannot grade the menu" >&2
  exit 2
fi

# An ARRAY, not a string: this repo lives under a path containing spaces, and an unquoted
# word-split of "$KIT"/*.rs turned every lookup into a missing-file error while the gate
# happily reported ORPHAN for all ten filters. The selftest fixtures sat in a space-free
# temp dir and so went green through the bug; there is now a spaced-path case below.
sources=()
while IFS= read -r -d '' f; do sources+=("$f"); done < <(find "$KIT" -maxdepth 1 -name '*.rs' -print0 2>/dev/null)
if [ "${#sources[@]}" -eq 0 ]; then
  echo "UNVERIFIED: no .rs test sources in $KIT - cannot resolve any filter" >&2
  exit 2
fi

# Grade EVERY filter the menu can hand to cargo, not just the FILTERS=( ... ) array. The
# menu's [s] recovery action calls the runner directly with `mainnet_covenant_recover`, which
# never appears in that array - so an array-only gate left the one action an operator reaches
# for when KAS is already stranded completely ungraded. Collect both shapes and dedupe.
filters=$(
  {
    sed -n '/^FILTERS=(/,/^)/p' "$TUI" | grep -oE '"[A-Za-z0-9_]+"' | tr -d '"'
    grep -oE '\b(mainnet_covenant|covenant_onchain)[A-Za-z0-9_]*' "$TUI"
  } | sort -u
)
if [ -z "$filters" ]; then
  echo "UNVERIFIED: parsed zero filters out of $TUI - the menu format changed" >&2
  exit 2
fi

# ---- NAMES/FILTERS index alignment ------------------------------------------------------
# Selection is an index into two parallel arrays. Count the quoted entries of each block the
# same way; a skew means some menu label runs a different test than it names. Both counts
# zero is the menu-format-changed shape and stays exit 2; a real skew is a defect, exit 1.
names_count=$(sed -n '/^NAMES=(/,/^)/p' "$TUI" | grep -cE '^[[:space:]]*"' || true)
filters_count=$(sed -n '/^FILTERS=(/,/^)/p' "$TUI" | grep -cE '^[[:space:]]*"' || true)
if [ "$names_count" -eq 0 ]; then
  echo "UNVERIFIED: parsed zero NAMES entries out of $TUI - the menu format changed" >&2
  exit 2
fi
if [ "$names_count" -ne "$filters_count" ]; then
  echo "COVENANT TUI FILTER GATE: FAIL - NAMES has $names_count entries, FILTERS has $filters_count." >&2
  echo "Selection is by index into parallel arrays: a skew runs the WRONG test under a right-looking label." >&2
  exit 1
fi
echo "  ok      NAMES/FILTERS index-aligned ($names_count entries each)"

# ---- optional registration cross-check against the release build ------------------------
# COVEX_TUI_CARGO_LIST_FILE points at saved `cargo test --release ... -- --ignored --list`
# output. Promised but unreadable/empty is exit 2 (never a silent pass); a filter absent
# from the listing is exit 1 even when the source grep below would clear it, because the
# menu hands the filter to cargo, and cargo only sees what the build REGISTERED.
LISTING="${COVEX_TUI_CARGO_LIST_FILE:-}"
if [ -n "$LISTING" ]; then
  if [ ! -s "$LISTING" ]; then
    echo "UNVERIFIED: COVEX_TUI_CARGO_LIST_FILE=$LISTING is missing or empty - the registration" >&2
    echo "cross-check was promised and cannot run, so nothing was graded." >&2
    exit 2
  fi
  if ! grep -qE ': test$' "$LISTING"; then
    echo "UNVERIFIED: $LISTING holds no ': test' rows - not cargo --list output" >&2
    exit 2
  fi
  unregistered=0
  while IFS= read -r f; do
    [ -n "$f" ] || continue
    if grep -E ': test$' "$LISTING" | grep -q "$f"; then
      echo "  ok      $f is registered in the release build"
    else
      echo "  MISSING $f  <- in the menu, greps in sources, but NOT registered in the build" >&2
      echo "          (an onchain_*.rs without its #[path] hook compiles nothing - commit both together)" >&2
      unregistered=$((unregistered + 1))
    fi
  done <<EOF
$filters
EOF
  if [ "$unregistered" -gt 0 ]; then
    echo "COVENANT TUI FILTER GATE: FAIL - $unregistered filter(s) not registered in the release build." >&2
    exit 1
  fi
else
  echo "  note    registration cross-check SKIPPED (COVEX_TUI_CARGO_LIST_FILE unset) - grading sources only"
fi

count=0
orphans=0
while IFS= read -r f; do
  [ -n "$f" ] || continue
  count=$((count + 1))
  # cargo matches a filter as a SUBSTRING of the full test path, so a filter is live if any
  # test function name starts with it. Mirror that rule rather than demanding an exact name.
  if grep -qE "fn ${f}[A-Za-z0-9_]*[[:space:]]*\(" "${sources[@]}"; then
    echo "  ok      $f"
  else
    echo "  ORPHAN  $f  <- matches no test function in covenant/*.rs"
    orphans=$((orphans + 1))
  fi
done <<EOF
$filters
EOF

# Informational only: a test the menu cannot reach is a coverage gap, not a false green, and
# some tests are deliberately runnable by filter alone. Never fails the gate.
for fn in $(grep -hoE "fn (mainnet_covenant|covenant_onchain)[A-Za-z0-9_]*" "${sources[@]}" | sed 's/^fn //' | sort -u); do
  reachable=0
  while IFS= read -r f; do
    case "$fn" in "$f"*) reachable=1 ;; esac
  done <<EOF
$filters
EOF
  [ "$reachable" -eq 1 ] || echo "  note    $fn is not reachable from the TUI menu"
done

if [ "$orphans" -gt 0 ]; then
  echo "COVENANT TUI FILTER GATE: FAIL - $orphans of $count filter(s) match no test." >&2
  echo "A menu entry that matches nothing makes cargo exit 0 having run nothing." >&2
  exit 1
fi

echo "COVENANT TUI FILTER GATE: OK - all $count filter(s) resolve to a test."
exit 0
