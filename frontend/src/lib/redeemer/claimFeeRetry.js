// Fee adaptation for the in-browser claim (Recover.jsx). Mainnet relay policy rejects a
// too-cheap spend with the node's own hint ("... under the required amount of N for compute
// mass M"); the backend covenant harness has always parsed that hint and rebuilt with exactly
// N (covenant/onchain_mainnet.rs, `required_fee_from_err`). The browser claim used to pay a
// fixed 2000-sompi fee with no retry, so on a node demanding mass-priced fees (observed:
// 175500 sompi for the hashlock claim shape on mainnet 2.0.1) the claim could NEVER broadcast.
// This module is the browser-side twin of that Rust parser plus the decision rule for when a
// rebuild is safe. Pure functions, unit-tested: this is a money path.

/**
 * Parse a Kaspa node's exact fee requirement out of a relay-policy rejection. Returns the
 * required fee in sompi as a BigInt, or null for ANY other error - which is what keeps a
 * script-caused rejection from ever being retried into extra fees.
 * The broadcast() wrapper embeds the node's message in its own text, so this matches inside
 * a larger string by design.
 *
 * @param {string|undefined} message
 * @returns {bigint|null}
 */
export function requiredFeeFromError(message) {
  const m = /required amount of ([0-9]+)/.exec(String(message || ''));
  if (!m) return null;
  try {
    const v = BigInt(m[1]);
    return v > 0n ? v : null;
  } catch {
    return null;
  }
}

/**
 * Ceiling for an AUTOMATIC fee retry: 0.005 KAS. Above this the page refuses to spend the
 * holder's coin on fees without them choosing to (the cold-recovery tool takes an explicit
 * fee). Observed mainnet demands for single-input P2SH claim shapes sit well under half of
 * this (~175500 sompi), so the cap only trips on something abnormal.
 */
export const MAX_ADAPTIVE_FEE_SOMPI = 500000n;

/** Broadcast attempts per claim (initial try + rebuilds). The node states its requirement
 *  exactly, so one rebuild normally lands; more than this means something else is wrong. */
export const MAX_BROADCAST_ATTEMPTS = 3;

/**
 * Decide what a failed broadcast means for the fee. Exactly one of:
 *   { retry: true,  fee }     - rebuild + re-sign the spend with `fee` and broadcast again
 *   { retry: false, reason }  - stop, with the honest reason to show the holder
 *   { retry: false, reason: null } - not a fee problem; surface the ORIGINAL error untouched
 *
 * A co-signed spend (multisig quorum, channel cooperative close) is never retried: every
 * collected signature commits the fee, so a silent fee change would invalidate the lot.
 *
 * @param {object} p
 * @param {string|undefined} p.errorMessage    - the broadcast failure text
 * @param {bigint} p.currentFee                - the fee the rejected spend paid
 * @param {number} p.attempt                   - 1-based broadcast attempt count
 * @param {boolean} p.cosigned                 - true for multisig / channel close
 * @param {bigint|null} [p.utxoAmountSompi]    - the coin being spent, when known
 */
export function nextClaimFee({ errorMessage, currentFee, attempt, cosigned, utxoAmountSompi }) {
  const required = requiredFeeFromError(errorMessage);
  if (required === null) return { retry: false, reason: null };
  if (cosigned) {
    return {
      retry: false,
      reason: `The node's relay policy demands a ${required}-sompi fee, but every collected `
        + `co-signature commits the ${currentFee}-sompi fee this spend was built with, so the fee `
        + `cannot be changed without invalidating them. Each co-signer must sign again over a `
        + `${required}-sompi-fee spend; until this page can collect that, assemble the spend with `
        + `the cold-recovery tool, which takes an explicit fee.`,
    };
  }
  if (attempt >= MAX_BROADCAST_ATTEMPTS) {
    return {
      retry: false,
      reason: `The node still rejected the fee after ${attempt} attempts (latest demand: `
        + `${required} sompi). Stopping rather than looping; use Sign & export or the `
        + `cold-recovery tool with an explicit fee.`,
    };
  }
  if (required <= currentFee) {
    return {
      retry: false,
      reason: `The node rejected the fee yet demands ${required} sompi, which this spend already `
        + `pays. That is not a shortfall this page can fix by raising the fee; broadcast from the `
        + `cold-recovery tool or another node.`,
    };
  }
  if (required > MAX_ADAPTIVE_FEE_SOMPI) {
    return {
      retry: false,
      reason: `The node demands a ${required}-sompi fee, above the ${MAX_ADAPTIVE_FEE_SOMPI}-sompi `
        + `ceiling this page will pay automatically. It will not spend that much of your coin on `
        + `fees without you choosing to: use the cold-recovery tool and set the fee yourself.`,
    };
  }
  if (utxoAmountSompi !== undefined && utxoAmountSompi !== null && required >= utxoAmountSompi) {
    return {
      retry: false,
      reason: `The node demands a ${required}-sompi fee, but the coin being spent holds only `
        + `${utxoAmountSompi} sompi - the fee would consume it entirely. There is nothing to `
        + `rescue by retrying.`,
    };
  }
  return { retry: true, fee: required };
}
