// noncustodialSpend.js - single source of truth for WHICH covenant kinds take the
// in-browser NON-CUSTODIAL redeem path (prepare-spend -> local verify-before-sign ->
// submit-signed; only signatures ever leave the browser). Extracted from the inline
// list in EnforcedDeploy.redeem() (multi-party plan I6) so inclusion is an
// exact-set-tested, conscious act - the same discipline deployGating.js applies to
// mainnet deploys.
//
// The backend's own allowed list (covenant_builder.rs prepare-spend, ~4765) is wider
// (it also serves rcsv / binary_oracle_select to other callers);
// THIS list is what the EnforcedDeploy page routes through its generic signer flow,
// so a kind belongs here only when that flow can actually complete every branch:
//   - the satisfier is assembled server-side from bare signatures, AND
//   - the page's verify-before-sign (verifyAndSignSpend / spendSighash) knows the
//     kind's sig-op count and lockTime/sequence coupling.
//
// I6 adds `deadman`: the exclusion was frontend-only all along - the backend
// prepare-spend has always allowed it (owner branch = default; heir branch =
// branch "heir"/"refund" with lock_time = the redeem's lock_daa).
//
// timedecay is IN: the live API spent both rungs on mainnet (anytime quorum and
// the after-lock recovery rung). oracle_escrow and oracle_enforced stay OUT
// (they need a resolver co-signature). binary_oracle_select and a parimutuel_bid
// refund are IN: prepare-spend assembles them from one local signature. Roster
// settlement stays off this list.

/** Base kinds (already split on ':') the EnforcedDeploy redeem flow signs locally. */
// rcsv (relative timelock, BIP68 CSV): the backend prepare-spend sets the input sequence to
// the committed min_sequence in spend_plan.sequence, which the local rebuilder signs over, so
// it redeems non-custodially exactly like the absolute timelock - it must be listed or a
// relative-timelock holder hits the mainnet refusal and is bounced to Recover (GAP 7).
export const NONCUSTODIAL_SPEND_KINDS = Object.freeze([
  'singlesig',
  'hashlock',
  'timelock',
  'rcsv',
  'multisig',
  'htlc',
  'channel',
  'deadman',
  // One signature plus a revealed secret, or the refund after the delay.
  // prepare-spend on the live API assembles these. Settlement of a roster stays off.
  'binary_oracle_select',
  'parimutuel_bid',
  'timedecay',
]);

/** Fail-closed: anything not explicitly listed takes the legacy/custodial fallback. */
export function isNoncustodialSpendKind(kindBase) {
  return NONCUSTODIAL_SPEND_KINDS.includes(kindBase);
}

/**
 * Branch choices the external-covenant panel offers per multi-branch kind, in
 * display order with the DEFAULT branch first (the panel highlights index 0 when
 * no branch is picked; prepare-spend treats an omitted branch as that default).
 * Honest labels: deadman's ELSE branch is the HEIR claim - the backend accepts
 * "heir" verbatim (covenant_builder.rs ~4828) and echoes it in spend_plan.branch.
 */
export const EXTERNAL_BRANCH_OPTIONS = Object.freeze({
  htlc: Object.freeze(['claim', 'refund']),
  channel: Object.freeze(['close', 'refund']),
  deadman: Object.freeze(['owner', 'heir']),
  binary_oracle_select: Object.freeze(['reveal_a', 'reveal_b', 'refund']),
  parimutuel_bid: Object.freeze(['refund']),
  timedecay: Object.freeze(['now', 'after']),
});
