// Plain coin rules read from redeem bytes, and the owner rule t14u for them.
//
// Every shape here (key only, key after a block score, key after the coin has aged,
// key plus a secret) lets the named key move the coin on its own. A visitor who adds
// KAS to such a coin hands it to that key. So a page never takes KAS from anyone but
// the named key for these rules: Add is offered only to that connected key, and the
// page's deposit path refuses everyone else. Pure functions, no network.
import { schnorrXonlyHexFromAddress } from './multiparty/kaspaAddress.js';

function scriptNumLE(hex) {
  const bytes = hex.match(/../g)?.map((h) => Number.parseInt(h, 16)) || [];
  if (!bytes.length) return 0;
  let v = 0n;
  for (let i = bytes.length - 1; i >= 0; i -= 1) {
    v = (v << 8n) | BigInt(i === bytes.length - 1 ? bytes[i] & 0x7f : bytes[i]);
  }
  if (bytes[bytes.length - 1] & 0x80) v = -v;
  return Number(v);
}

/** Read the four plain shapes from redeem bytes. Anything else is { shape: 'other' }. */
export function readCoinRule(redeemHex) {
  const r = String(redeemHex || '').toLowerCase().trim();
  let m = /^20([0-9a-f]{64})ac$/.exec(r);
  if (m) return { shape: 'key', key: m[1] };
  m = /^0([1-8])((?:[0-9a-f]{2})+?)(b0|b1)20([0-9a-f]{64})ac$/.exec(r);
  if (m && m[2].length === Number(m[1]) * 2) {
    const n = scriptNumLE(m[2]);
    if (n > 0) return m[3] === 'b0' ? { shape: 'after-score', key: m[4], score: n } : { shape: 'after-age', key: m[4], age: n };
  }
  m = /^aa20([0-9a-f]{64})8820([0-9a-f]{64})ac$/.exec(r);
  if (m) return { shape: 'key-secret', key: m[2], hash: m[1] };
  return { shape: 'other' };
}

/** t14u: only the key named in the rule may add to a coin that key alone can move. */
export function coinRuleAddAllowed(rule, viewerAddress) {
  if (!rule || !rule.key) return false;
  const viewer = schnorrXonlyHexFromAddress(String(viewerAddress || ''));
  return !!viewer && viewer === rule.key;
}

/** The page's deposit guard: true when these redeem bytes let one key move the coin and the
 *  connected wallet is not that key. Other rules are left to their own checks. */
export function creatorKeyDepositBlocked(redeemHex, viewerAddress) {
  const rule = readCoinRule(redeemHex);
  if (!rule.key) return false;
  return !coinRuleAddAllowed(rule, viewerAddress);
}

export const CREATOR_KEY_DEPOSIT_NOTE = 'Only the named key can move these coins, so this page takes no KAS from other wallets for this rule.';
