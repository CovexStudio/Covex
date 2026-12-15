// deadman.js - pure validation + spec building for the real-owner dead-man's-switch
// deploy (multi-party plan I6).
//
// THE BACKEND CONTRACT (covenant_builder.rs build_redeem_from_spec "deadman", ~5451):
//   prepare-deploy redeem spec = { kind: 'deadman', pubkeys_hex: [heir_xonly], lock_daa }
//   The OWNER is the deployer's x-only pubkey, derived SERVER-SIDE from deployer_addr -
//   i.e. the connected USER's key, never a dev wallet and never a field of this spec.
//   The resulting redeem script is:
//     OP_IF <owner> OpCheckSig
//     OP_ELSE <lock_daa> OpCheckLockTimeVerify <heir> OpCheckSig OP_ENDIF
//   Owner branch (IF): spendable at ANY time. Heir branch (ELSE): spendable only once
//   the chain's DAA score reaches lock_daa, enforced by CLTV - the spend tx must carry
//   lock_time >= lock_daa with a non-final sequence.
//
// HONESTY RULES (load-bearing):
//   - A mis-decoded heir key = an inheritance branch nobody can sign = the entire
//     point of the covenant silently burned. The heir input goes through the same
//     paranoid address decoder as multisig members (kaspaAddress.js: real checksum,
//     version checks, on-curve check).
//   - heir === owner is refused: the switch would "pass on" funds to the key that
//     already owns them, which is not inheritance - it is a timelocked no-op that
//     reads as one.
//   - Deploy locks real funds: invalid input is REFUSED with the reason, never
//     silently fixed up (same discipline as multisigMembers.js).

import { memberInputToXonly } from './kaspaAddress';

const fail = (error) => ({ ok: false, error });

/**
 * Validate the heir input for a real-owner deadman deploy. Returns either
 * `{ ok: true, heir_xonly }` (lowercase 64-hex) or `{ ok: false, error }`.
 *
 * @param {string} heirInput - the heir's Kaspa address (schnorr/PubKey version,
 *        decoded locally) or their 64-hex x-only pubkey
 * @param {string} networkId - app network id ('testnet-10', 'mainnet', ...)
 * @param {{ ownerXonly?: string }} [opts] - the deployer/owner x-only pubkey when
 *        known; the heir must be a DIFFERENT key
 */
export function validateDeadmanConfig(heirInput, networkId, opts = {}) {
  const s = String(heirInput ?? '').trim();
  if (!s) {
    return fail("Enter the heir's Kaspa address (schnorr / PubKey version) or their 64-hex x-only public key. Without an heir key there is no one to inherit.");
  }
  let heir;
  try {
    heir = memberInputToXonly(s, networkId);
  } catch (e) {
    return fail(`Heir: ${e && e.message ? e.message : e}`);
  }
  const owner = String(opts.ownerXonly ?? '').trim().toLowerCase().replace(/^0x/, '');
  if (owner && owner === heir) {
    return fail('The heir is the same key as the owner (your connected key): the switch would pass funds to the key that already holds them, so nothing would be inherited. Enter a different heir key.');
  }
  return { ok: true, heir_xonly: heir };
}

/**
 * Build the EXACT prepare-deploy redeem spec for a real-owner deadman covenant.
 * Deliberately contains NO owner field: the backend derives the owner branch from
 * deployer_addr (the connected user's address), which is what makes I6's deploy
 * non-custodial - deadman.test.js pins the exact key set of this object.
 *
 * @param {{ heirXonly: string, lockDaa: number }} p
 *        heirXonly - validated lowercase-or-uppercase 64-hex heir key
 *        lockDaa   - the ABSOLUTE chain DAA score from which the heir may claim
 * @returns {{ kind: 'deadman', pubkeys_hex: string[], lock_daa: number }}
 */
export function buildDeadmanRedeemSpec({ heirXonly, lockDaa } = {}) {
  const heir = String(heirXonly ?? '').trim().toLowerCase().replace(/^0x/, '');
  if (!/^[0-9a-f]{64}$/.test(heir)) {
    throw new Error('buildDeadmanRedeemSpec: heirXonly must be a 64-hex x-only pubkey (validate it first).');
  }
  if (typeof lockDaa !== 'number' || !Number.isSafeInteger(lockDaa) || lockDaa <= 0) {
    throw new Error('buildDeadmanRedeemSpec: lockDaa must be a positive safe integer (the absolute DAA score of the inheritance deadline).');
  }
  return { kind: 'deadman', pubkeys_hex: [heir], lock_daa: lockDaa };
}

/**
 * Honest, single-source who-can-do-what-when summary for a deployed deadman
 * covenant. DAA-based on purpose: the deadline is the chain's DAA score (a chain
 * clock, ~10 blocks/sec), exactly how the backend encodes it into CLTV.
 *
 * @param {{ lockDaa: number, tipDaa?: number|null }} p
 * @returns {string}
 */
export function deadmanScheduleSummary({ lockDaa, tipDaa = null } = {}) {
  if (typeof lockDaa !== 'number' || !Number.isSafeInteger(lockDaa) || lockDaa <= 0) {
    throw new Error('deadmanScheduleSummary: lockDaa must be a positive safe integer.');
  }
  const base = `The owner key can spend (or re-lock) at any time, before or after the deadline. The heir key can claim only once the DAA score reaches ${lockDaa} - enforced by OpCheckLockTimeVerify on the heir branch, not by Covex.`;
  if (tipDaa == null || !Number.isSafeInteger(tipDaa)) return base;
  if (tipDaa >= lockDaa) {
    return `${base} That deadline has already passed (tip DAA ${tipDaa}): the heir branch is claimable now.`;
  }
  const blocks = lockDaa - tipDaa;
  return `${base} About ${blocks} blocks to go (tip DAA ${tipDaa}; Kaspa runs ~10 blocks/sec, so roughly ${Math.round(blocks / 10)} seconds).`;
}
