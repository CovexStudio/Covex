// liveRedeem.js (grokbot3 CC-29). A stateful covenant moves to a new script on every call, but a
// claim record keeps the redeem script it was claimed with. The script of the newest coin is
// needed to build the next call, so it is looked up from what this browser saw when it sent the
// last call, or from the event record Covex holds, and only used when its hash is the live hash.
import { scriptHashOf } from './claimModel.js';

const KEY = (hash) => `covex:redeem:${hash}`;
const store = () => { try { return typeof localStorage !== 'undefined' ? localStorage : null; } catch { return null; } };

/** Remember the script of a coin this browser just created, under its own hash. */
export function rememberRedeem(redeemHex, storage = store()) {
  const hash = scriptHashOf(redeemHex);
  if (!hash || !storage) return hash;
  try { storage.setItem(KEY(hash), redeemHex); } catch { /* storage full or blocked */ }
  return hash;
}

export function recallRedeem(hash, storage = store()) {
  if (!hash || !storage) return '';
  try {
    const r = storage.getItem(KEY(hash)) || '';
    return r && scriptHashOf(r) === hash ? r : '';
  } catch { return ''; }
}

/**
 * The redeem script of the live coin: the claimed script when the live hash is still the claimed
 * one, else a remembered or recorded script whose hash matches. '' when none is known.
 */
export function liveRedeemFor({ claim, liveHash, eventRedeem = '', apiRedeem = '', storage }) {
  if (!claim) return '';
  if (!liveHash || liveHash === claim.script_hash) return claim.redeem_hex || '';
  const mine = recallRedeem(liveHash, storage);
  if (mine) return mine;
  // The script Covex stored for the live coin (latest_script_hex): any visitor on any device gets it.
  if (apiRedeem && scriptHashOf(apiRedeem) === liveHash) return apiRedeem;
  if (eventRedeem && scriptHashOf(eventRedeem) === liveHash) return eventRedeem;
  return '';
}
