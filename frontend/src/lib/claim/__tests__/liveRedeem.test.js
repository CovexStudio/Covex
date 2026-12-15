import { describe, expect, it } from 'vitest';
import { liveRedeemFor, recallRedeem, rememberRedeem } from '../liveRedeem.js';
import { scriptHashOf } from '../claimModel.js';

const mem = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, v) }; };
const A = '51'.repeat(40);
const B = '52'.repeat(40);
const claim = { script_hash: scriptHashOf(A), redeem_hex: A };

describe('live redeem', () => {
  it('uses the claimed script while the live hash is the claimed one', () => {
    expect(liveRedeemFor({ claim, liveHash: claim.script_hash, storage: mem() })).toBe(A);
    expect(liveRedeemFor({ claim, liveHash: '', storage: mem() })).toBe(A);
  });
  it('finds the script this browser saw when it sent the last call', () => {
    const s = mem();
    const hash = rememberRedeem(B, s);
    expect(hash).toBe(scriptHashOf(B));
    expect(recallRedeem(hash, s)).toBe(B);
    expect(liveRedeemFor({ claim, liveHash: hash, storage: s })).toBe(B);
  });
  it('takes a recorded script only when its hash matches, else says it does not know', () => {
    const hash = scriptHashOf(B);
    expect(liveRedeemFor({ claim, liveHash: hash, eventRedeem: B, storage: mem() })).toBe(B);
    expect(liveRedeemFor({ claim, liveHash: hash, eventRedeem: A, storage: mem() })).toBe('');
    expect(liveRedeemFor({ claim, liveHash: hash, storage: mem() })).toBe('');
  });
  it('refuses a stored script that no longer matches its key', () => {
    const s = mem(); s.setItem(`covex:redeem:${scriptHashOf(B)}`, A);
    expect(recallRedeem(scriptHashOf(B), s)).toBe('');
  });
  it('uses the script Covex stored for the live coin in a fresh browser, only when its hash matches', () => {
    const hash = scriptHashOf(B);
    expect(liveRedeemFor({ claim, liveHash: hash, apiRedeem: B, storage: mem() })).toBe(B);
    expect(liveRedeemFor({ claim, liveHash: hash, apiRedeem: A, storage: mem() })).toBe('');
  });
});
