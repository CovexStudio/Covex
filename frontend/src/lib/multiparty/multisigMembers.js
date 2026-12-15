// multisigMembers.js - pure validation for the real-member multisig deploy form
// (multi-party plan I1).
//
// THE M-OF-N CONTRACT: the backend's non-custodial prepare-deploy accepts
// `redeem: { kind: 'multisig', pubkeys_hex: [n keys], required: m }` and builds
// `OP_m <keys> OP_n OpCheckMultiSig` for ANY 1 <= m <= n
// (covenant_builder.rs build_redeem_from_spec: required = spec.required.unwrap_or(n);
// the server satisfier assembles true m-subsets). The old UI hard-wired the
// 2-of-2 dev-wallet demo - this module is where m-of-n becomes user-settable,
// so its bounds checks ARE the money-safety layer: everything is validated
// loudly, nothing is silently clamped at deploy time.

import { memberInputToXonly } from './kaspaAddress';

/** A multisig of one key is just singlesig with extra steps - require real plurality. */
export const MIN_MEMBERS = 2;
/** UI cap. The consensus script supports more; 10 keeps the form and the
 *  hand-collected co-signature flow (until the I2 spend UX lands) sane. */
export const MAX_MEMBERS = 10;

/**
 * Clamp the "required" selector when the member list changes (UI convenience,
 * NOT the deploy-time validator). Unset/garbage defaults to n, mirroring the
 * backend's own default when `required` is omitted (unwrap_or(n)).
 *
 * @param {number|string|null|undefined} required
 * @param {number} memberCount
 * @returns {number} an integer in [1, memberCount]
 */
export function clampRequired(required, memberCount) {
  const n = Math.max(1, Math.floor(Number(memberCount) || 1));
  if (required == null || String(required).trim() === '') return n;
  const r = Math.floor(Number(required));
  if (!Number.isFinite(r)) return n;
  return Math.min(Math.max(r, 1), n);
}

const fail = (error) => ({ ok: false, error });

/**
 * Validate the whole real-member config for deploy. Returns either
 * `{ ok: true, pubkeys_hex, required }` (exactly what the prepare-deploy redeem
 * spec needs) or `{ ok: false, error }` with a message naming the offending
 * member. Deploy locks real funds: invalid input is REFUSED with the reason,
 * never silently fixed up.
 *
 * @param {string[]} memberInputs - one address or 64-hex x-only pubkey per member
 * @param {number|string} required - m of the m-of-n quorum
 * @param {string} networkId - app network id ('testnet-10', 'mainnet', ...)
 */
export function validateMultisigConfig(memberInputs, required, networkId) {
  const inputs = Array.isArray(memberInputs) ? memberInputs.map((s) => String(s ?? '').trim()) : [];
  if (inputs.length < MIN_MEMBERS) {
    return fail(`A multisig needs at least ${MIN_MEMBERS} member keys (a 1-key multisig is just a single-key covenant - use that tile instead).`);
  }
  if (inputs.length > MAX_MEMBERS) {
    return fail(`At most ${MAX_MEMBERS} members are supported in this form.`);
  }
  const pubkeys = [];
  for (let i = 0; i < inputs.length; i++) {
    if (!inputs[i]) {
      return fail(`Member ${i + 1} is empty: enter that member's Kaspa address or 64-hex x-only public key.`);
    }
    let xonly;
    try {
      xonly = memberInputToXonly(inputs[i], networkId);
    } catch (e) {
      return fail(`Member ${i + 1}: ${e && e.message ? e.message : e}`);
    }
    const dup = pubkeys.indexOf(xonly);
    if (dup !== -1) {
      return fail(`Member ${i + 1} is the same key as member ${dup + 1} (an address and a raw pubkey can be the same key in different clothes). Each member must be distinct - a duplicated key would count one person twice toward the quorum.`);
    }
    pubkeys.push(xonly);
  }
  // m-of-n bounds. NOT clamped here: a wrong quorum on a money action must
  // surface as an error the user consciously fixes.
  const rNum = Number(required);
  const r = Math.floor(rNum);
  if (required == null || String(required).trim() === '' || !Number.isFinite(rNum)) {
    return fail('Set how many signatures are required to spend (the m in m-of-n).');
  }
  if (r !== rNum) {
    return fail('Required signatures must be a whole number.');
  }
  if (r < 1) {
    return fail('Required signatures must be at least 1.');
  }
  if (r > pubkeys.length) {
    return fail(`Required signatures (${r}) cannot exceed the number of members (${pubkeys.length}).`);
  }
  return { ok: true, pubkeys_hex: pubkeys, required: r };
}
