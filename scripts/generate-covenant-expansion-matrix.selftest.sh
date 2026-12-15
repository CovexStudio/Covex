#!/usr/bin/env bash
# generate-covenant-expansion-matrix.selftest.sh - prove the roster matrix generator can
# refuse. AGENTS.md rule 6: no oracle is trusted before it has been watched failing.
#
# Plants, in fixture trees, each defect the generator exists to catch:
#   - a scan source missing entirely (exit 2, never a silent half-matrix)
#   - a pinned must-probe whose builder fn was renamed away (exit 1, the matrix-went-stale
#     shape that hand-written inventories can never produce)
#   - a receipts dir explicitly requested but absent (exit 2)
# and a healthy fixture that must generate (exit 0) with derived cells present.

set -uo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
GEN="${HERE}/generate-covenant-expansion-matrix.mjs"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

pass=0
failures=0

expect() {
  local want="$1" name="$2"; shift 2
  local out rc
  out="$(node "$GEN" "$@" 2>&1)"; rc=$?
  if [ "$rc" -eq "$want" ]; then
    printf 'ok     %-52s exit %s\n' "$name" "$rc"
    pass=$((pass + 1))
  else
    printf 'NOT OK %-52s wanted exit %s, got %s\n' "$name" "$want" "$rc"
    printf '%s\n' "$out" | sed 's/^/         | /'
    failures=$((failures + 1))
  fi
}

# Build a fixture tree. $1 = root dir; $2 = "with-pins" | "renamed-pin".
make_tree() {
  local root="$1" mode="$2"
  mkdir -p "$root/backend/src" "$root/covenant" "$root/frontend/src/lib/multiparty"
  {
    if [ "$mode" = "with-pins" ]; then
      printf 'pub fn redeem_timedecay_multisig() {}\n'
    else
      printf 'pub fn redeem_timedecay_multisig_v2() {}\n'
    fi
    printf 'pub fn redeem_htlc() {}\n'
    printf 'pub fn redeem_binary_oracle_select() {}\n'
    printf 'pub fn redeem_oracle_escrow() {}\n'
    printf 'pub fn redeem_oracle_escrow_refundable() {}\n'
    printf 'pub fn redeem_channel() {}\n'
    printf 'pub const NONCUSTODIAL_WALLET_KINDS: &[&str] = &[\n    "htlc",\n    "channel",\n];\n'
    printf 'mod tests {\n'
    printf '    fn timedecay_multisig_now_and_after_timeout() {}\n'
    printf '    fn channel_cooperative_close_and_timeout_refund() {}\n'
    printf '}\n'
  } > "$root/backend/src/covenant_builder.rs"
  {
    printf '#!/usr/bin/env bash\nNAMES=(\n    "htlc entry"\n    "timedecay entry"\n)\nFILTERS=(\n'
    printf '    "mainnet_covenant_htlc"\n    "mainnet_covenant_timedecay"\n)\n'
  } > "$root/covenant/tui.sh"
  printf '// fixture kit test\nasync fn mainnet_covenant_htlc_forged_reject_then_claim() {}\n' \
    > "$root/covenant/onchain_fixture.rs"
  printf "export const MAINNET_CAPABLE_KINDS = ['htlc'];\n" \
    > "$root/frontend/src/lib/multiparty/deployGating.js"
}

# --- healthy tree generates, and its cells are DERIVED, not authored ----------------------
make_tree "$TMP/good" with-pins
expect 0 "healthy fixture generates" --root "$TMP/good" --out "$TMP/good-matrix.md"
if grep -q "redeem_timedecay_multisig" "$TMP/good-matrix.md" \
   && grep -q "mainnet_covenant_timedecay" "$TMP/good-matrix.md" \
   && grep -q "UNSCANNED-HERE" "$TMP/good-matrix.md"; then
  printf 'ok     %-52s\n' "derived cells present in the output"; pass=$((pass + 1))
else
  printf 'NOT OK %-52s\n' "derived cells present in the output"; failures=$((failures + 1))
fi

# --- the stale-pin shape: a pinned builder renamed away must turn the matrix RED ----------
make_tree "$TMP/stale" renamed-pin
expect 1 "renamed pinned builder is a FAIL (stale matrix)" --root "$TMP/stale" --out "$TMP/stale-matrix.md"

# --- cannot-verify shapes ------------------------------------------------------------------
make_tree "$TMP/notui" with-pins
rm "$TMP/notui/covenant/tui.sh"
expect 2 "missing tui.sh is UNVERIFIED" --root "$TMP/notui" --out "$TMP/x.md"

make_tree "$TMP/nogating" with-pins
rm "$TMP/nogating/frontend/src/lib/multiparty/deployGating.js"
expect 2 "missing deploy gating source is UNVERIFIED" --root "$TMP/nogating" --out "$TMP/x.md"

make_tree "$TMP/noreceipts" with-pins
expect 2 "requested receipts dir absent is UNVERIFIED" --root "$TMP/noreceipts" --out "$TMP/x.md" --receipts "$TMP/noreceipts/does-not-exist"

# --- a receipts dir that exists IS scanned and named in the output ------------------------
make_tree "$TMP/withreceipts" with-pins
mkdir -p "$TMP/withreceipts/receipts"
printf '{"test":"mainnet_covenant_htlc","refund":"branch spent","txid":"abc"}\n' \
  > "$TMP/withreceipts/receipts/htlc-refund-receipt.json"
expect 0 "receipts dir scanned when present" --root "$TMP/withreceipts" --out "$TMP/wr-matrix.md" --receipts "$TMP/withreceipts/receipts"
if grep -q "htlc-refund-receipt.json" "$TMP/wr-matrix.md" && ! grep -q "UNSCANNED-HERE" "$TMP/wr-matrix.md"; then
  printf 'ok     %-52s\n' "receipt hit lands in the matching row"; pass=$((pass + 1))
else
  printf 'NOT OK %-52s\n' "receipt hit lands in the matching row"; failures=$((failures + 1))
fi

printf '\n%s case(s) passed, %s failed\n' "$pass" "$failures"
[ "$failures" -eq 0 ] || { printf 'SELFTEST FAILED - the matrix generator is not trustworthy\n'; exit 1; }
printf 'SELFTEST PASSED - the matrix generator has been watched refusing and generating\n'
exit 0
