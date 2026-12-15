#!/usr/bin/env bash
# VERIFY THE VERIFIER for scripts/check-treasury-address-agreement.sh.
#
# That gate stands between "the site shows customers one treasury address while the payment
# verifier watches another" and nobody noticing, and it will spend almost all of its life printing
# PASS. A green tick from a check that cannot go red is worse than no check at all, so this feeds it
# broken worlds and demands each one goes red, plus one good world and demands that stays green (a
# check that always fails would "catch" everything and be equally worthless).
#
# The cases below are chosen around the specific way a string check rots: it greps for something,
# the something gets renamed or deleted, the grep finds nothing, and the check reports success
# having inspected an empty set. Cases 3 to 7 and 10 to 14 are exactly that shape - the subject is
# absent, renamed, or no longer wired - and every one of them MUST report "cannot verify" instead
# of passing.
#
# It is hermetic: fixture trees under a temporary directory, built by copying the real files and
# then breaking one thing at a time. It touches nothing outside its own temporary directory,
# compiles nothing, and reaches no host.
#
#   bash scripts/check-treasury-address-agreement.selftest.sh
#
# Exit 0 only if every case behaved exactly as demanded.
set -uo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
CHECKER="$HERE/check-treasury-address-agreement.sh"
REPO="$(cd "$HERE/.." && pwd)"
[ -f "$CHECKER" ] || { echo "FAIL: cannot find $CHECKER"; exit 2; }

WORK=$(mktemp -d 2>/dev/null) || { echo "FAIL: mktemp -d does not work here, so nothing can be tested"; exit 2; }
trap 'rm -rf "$WORK"' EXIT

# The address the live service was monitoring on 2026-08-05 while the site displayed another one.
# Used here only as a second, different, well-formed mainnet address to force a disagreement.
# It is a TESTING wallet whose seed sits in a plaintext file and is permanently disqualified from
# holding customer money, so it is deliberately never the value under test - only the wrong one.
OTHER_ADDR="kaspa:qrc3hfvy38dw9228za3y78hfffqfqmrnc7gc54exadmyl6d2hwrcz6e3spgde"

CASES=0
FAILURES=0

# ---- fixture: a copy of the real tree's treasury-relevant files ----------------------------------
SOURCES="
frontend/src/config/mainnet-treasury.address
frontend/src/config/treasury.js
frontend/src/pages/Pricing.jsx
frontend/src/pages/Treasury.jsx
frontend/src/components/CovexTerminal.jsx
backend/src/mainnet_treasury.address
backend/src/dev_wallets.rs
backend/src/main.rs
"

new_tree() { # <name> -> echoes the path of a fresh good fixture
  local dir="$WORK/$1"
  rm -rf "$dir"
  local rel
  for rel in $SOURCES; do
    [ -f "$REPO/$rel" ] || { echo "FAIL: fixture source $rel is missing from the repository" >&2; return 1; }
    mkdir -p "$dir/$(dirname "$rel")"
    cp "$REPO/$rel" "$dir/$rel"
  done
  printf '%s' "$dir"
}

# ---- case runner ---------------------------------------------------------------------------------
# expect_red <name> <expected-substring> <tree>
expect_red() {
  local name="$1" needle="$2" tree="$3" out rc
  CASES=$((CASES + 1))
  out=$(bash "$CHECKER" "$tree" 2>&1); rc=$?
  if [ "$rc" = "0" ]; then
    echo "FAIL [$name]: the checker PASSED a tree it must reject. This is the vacuous-pass failure"
    echo "             mode the gate exists to avoid."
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

# expect_green <name> <tree>
expect_green() {
  local name="$1" tree="$2" out rc
  CASES=$((CASES + 1))
  out=$(bash "$CHECKER" "$tree" 2>&1); rc=$?
  if [ "$rc" != "0" ]; then
    echo "FAIL [$name]: the checker REJECTED a good tree. A gate that cannot go green gets"
    echo "             switched off and takes the real findings with it."
    printf '%s\n' "$out" | sed 's/^/             | /'
    FAILURES=$((FAILURES + 1)); return
  fi
  echo "ok   [$name]: green"
}

# ---- 1. the good world must pass -----------------------------------------------------------------
T=$(new_tree good) || exit 2
expect_green "good tree passes" "$T"

# ---- 2. the actual bug: the two addresses disagree ------------------------------------------------
T=$(new_tree differ) || exit 2
printf '%s\n' "$OTHER_ADDR" > "$T/backend/src/mainnet_treasury.address"
expect_red "addresses differ" "TREASURY ADDRESS DISAGREEMENT" "$T"
# ...and the operator must be able to see BOTH addresses in the failure.
CASES=$((CASES + 1))
OUT=$(bash "$CHECKER" "$T" 2>&1)
if printf '%s' "$OUT" | grep -qF "$OTHER_ADDR" && \
   printf '%s' "$OUT" | grep -qF "$(tr -d '\r\n' < "$REPO/frontend/src/config/mainnet-treasury.address")"; then
  echo "ok   [disagreement names both addresses]"
else
  echo "FAIL [disagreement names both addresses]: the failure must print what the site shows AND"
  echo "     what the verifier would watch, or the operator cannot tell which is which."
  FAILURES=$((FAILURES + 1))
fi

# ---- 3. NON-VACUITY: the address the check greps for is simply gone -------------------------------
T=$(new_tree fe_addr_absent) || exit 2
rm -f "$T/frontend/src/config/mainnet-treasury.address"
expect_red "frontend address file absent" "CANNOT VERIFY" "$T"

# ---- 4. same, backend side -----------------------------------------------------------------------
T=$(new_tree be_addr_absent) || exit 2
rm -f "$T/backend/src/mainnet_treasury.address"
expect_red "backend address file absent" "CANNOT VERIFY" "$T"

# ---- 5. NON-VACUITY: renamed rather than deleted (the quiet version) ------------------------------
T=$(new_tree fe_addr_renamed) || exit 2
mv "$T/frontend/src/config/mainnet-treasury.address" "$T/frontend/src/config/treasury-address.txt"
expect_red "frontend address file renamed" "CANNOT VERIFY" "$T"

# ---- 6. NON-VACUITY: an entirely empty tree -------------------------------------------------------
mkdir -p "$WORK/empty"
expect_red "empty tree" "CANNOT VERIFY" "$WORK/empty"

# ---- 7. the frontend stops deriving from the file (literal pasted back into the module) -----------
T=$(new_tree fe_cfg_unwired) || exit 2
cat > "$T/frontend/src/config/treasury.js" <<EOF
export const MAINNET_TREASURY_ADDRESS = '$OTHER_ADDR';
EOF
expect_red "frontend module no longer embeds the file" "CANNOT VERIFY" "$T"

# ---- 8. a display surface hardcodes an address again ----------------------------------------------
T=$(new_tree fe_literal_back) || exit 2
printf "\nconst PASTED_BY_HAND = '%s';\n" "$OTHER_ADDR" >> "$T/frontend/src/pages/Treasury.jsx"
expect_red "address literal back in a display surface" "literal is back in shipped frontend source" "$T"

# ---- 9. nothing on the site actually consumes the address any more --------------------------------
T=$(new_tree fe_no_importers) || exit 2
for f in pages/Pricing.jsx pages/Treasury.jsx components/CovexTerminal.jsx; do
  sed 's/MAINNET_TREASURY_ADDRESS/SOME_OTHER_SOURCE/g' "$T/frontend/src/$f" > "$T/frontend/src/$f.tmp"
  mv "$T/frontend/src/$f.tmp" "$T/frontend/src/$f"
done
expect_red "no display surface imports the address" "CANNOT VERIFY" "$T"

# ---- 10. the Rust constant stops being the file ---------------------------------------------------
T=$(new_tree be_const_unwired) || exit 2
sed "s|include_str!(\"mainnet_treasury.address\").trim_ascii()|\"$OTHER_ADDR\"|" \
  "$T/backend/src/dev_wallets.rs" > "$T/backend/src/dev_wallets.rs.tmp"
mv "$T/backend/src/dev_wallets.rs.tmp" "$T/backend/src/dev_wallets.rs"
expect_red "backend constant is a literal again" "CANNOT VERIFY" "$T"

# ---- 11. the boot assertion is deleted -------------------------------------------------------------
T=$(new_tree boot_gate_gone) || exit 2
grep -v "validate_treasury_matches_storefront" "$T/backend/src/main.rs" > "$T/backend/src/main.rs.tmp"
mv "$T/backend/src/main.rs.tmp" "$T/backend/src/main.rs"
expect_red "boot assertion deleted" "CANNOT VERIFY" "$T"

# ---- 12. the definition survives but the boot no longer calls it ----------------------------------
# (Was: "only one of the two startup paths is gated", planting the removal of the extra-network
# call. That path was deleted with the mainnet-only directive, so the equivalent mutation is now
# the primary call site itself: definition present, call gone - the exact shape the count check
# exists to catch.)
T=$(new_tree boot_gate_half_wired) || exit 2
awk '
  /validate_treasury_matches_storefront\(&network/ && !done { print "    // call site removed by the selftest"; done=1; next }
  { print }
' "$T/backend/src/main.rs" > "$T/backend/src/main.rs.tmp"
mv "$T/backend/src/main.rs.tmp" "$T/backend/src/main.rs"
expect_red "the primary call site unwired" "CANNOT VERIFY" "$T"

# ---- 13. the boot assertion logs but no longer exits ------------------------------------------------
T=$(new_tree boot_gate_does_not_exit) || exit 2
awk '
  /fn treasury_disagreement_fatal/ { start = NR }
  start && NR > start && NR <= start + 20 && /process::exit\(1\)/ { print "    // exit removed by the selftest"; next }
  { print }
' "$T/backend/src/main.rs" > "$T/backend/src/main.rs.tmp"
mv "$T/backend/src/main.rs.tmp" "$T/backend/src/main.rs"
expect_red "boot assertion no longer exits" "no longer exits" "$T"

# ---- 14. the address file exists but says something that is not an address ------------------------
T=$(new_tree addr_file_garbage) || exit 2
printf 'TODO: put the real address here\n' > "$T/frontend/src/config/mainnet-treasury.address"
expect_red "address file holds a placeholder" "CANNOT VERIFY" "$T"

T=$(new_tree addr_file_two_lines) || exit 2
printf '%s\n%s\n' "$OTHER_ADDR" "$OTHER_ADDR" > "$T/backend/src/mainnet_treasury.address"
expect_red "address file holds two lines" "CANNOT VERIFY" "$T"

T=$(new_tree addr_file_empty) || exit 2
: > "$T/backend/src/mainnet_treasury.address"
expect_red "address file is empty" "CANNOT VERIFY" "$T"

# ---- verdict ---------------------------------------------------------------------------------------
echo
if [ "$FAILURES" != "0" ]; then
  echo "SELFTEST: FAIL ($FAILURES of $CASES cases behaved wrongly)."
  echo "          Until this passes, nothing the treasury gate says can be trusted."
  exit 1
fi
echo "SELFTEST: PASS ($CASES cases: the gate goes green on a good tree, red on a disagreement, and"
echo "          refuses to pass when its subject is absent, renamed, unwired or unreadable)."
exit 0
