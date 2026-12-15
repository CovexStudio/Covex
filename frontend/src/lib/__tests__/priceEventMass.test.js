import { describe, it, expect } from 'vitest';
import { createBody, EVENT_OPEN_SOMPI } from '../covenantGames.js';
import { storageMass, SAFE_STORAGE_MASS, MAX_STORAGE_MASS } from '../storageMass.js';
import { fundText } from '../../sites/siteKinds.js';

const K = 'ab'.repeat(32);
const KAS = 100000000;
const cov = (v) => ({ value: Math.round(v * KAS), scriptLen: 35, covenant: true });
const p2pk = (v) => ({ value: Math.round(v * KAS), scriptLen: 34 });

// Last payout of a price event with a fee: the state coin keeps the fee plus what is left of the
// opening coin (a covenant output), the receipt owner gets owed plus the 0.5 KAS receipt.
function lastPay(open, steps, stepFee, owed) {
  const keep = open - steps * stepFee + 0.01; // 1 KAS on the other side at 1 percent
  return storageMass([cov(keep + owed), cov(0.5)], [cov(keep), p2pk(owed + 0.5 - 0.02)]);
}

describe('price event opening coin and storage mass', () => {
  it('price_event and pool_event open with 1 KAS (owner t34u, grokbot2 audit)', () => {
    const ctx = { daa: 600000000, creator: K };
    expect(EVENT_OPEN_SOMPI).toBe(100000000);
    expect(createBody('price_event', { feePercent: '2', lineUsd: '0.03' }, ctx).stakeSompi).toBe(100000000);
    expect(fundText('price_event', {})).toContain('1 KAS opening coin');
    expect(createBody('pool_event', { feePercent: '2', p1Usd: '0.02', p2Usd: '0.03', p3Usd: '0.05' }, ctx).stakeSompi).toBe(100000000);
  });

  it('a griefed opening coin of 1 KAS keeps the last fee payout far under the limit', () => {
    // close, 7 proposals and finalize at the 0.05 KAS the script allows burn 0.45 KAS
    expect(lastPay(1, 9, 0.05, 100)).toBeLessThan(SAFE_STORAGE_MASS);
    expect(lastPay(1, 9, 0.05, 0.25)).toBeLessThan(SAFE_STORAGE_MASS);
    // the same griefing took a 0.3 KAS coin to nothing, which the node refuses
    expect(lastPay(0.3, 9, 0.05, 100)).toBeGreaterThan(MAX_STORAGE_MASS);
  });

  it('the create stays under the margin with a large wallet coin', () => {
    const m = storageMass([p2pk(500), cov(0.2)], [cov(1), cov(0.2), p2pk(500 - 1 - 0.01)]);
    expect(m).toBeLessThan(SAFE_STORAGE_MASS);
    // 0.2 KAS sat right at the margin
    expect(storageMass([p2pk(500), cov(0.2)], [cov(0.2), cov(0.2), p2pk(500 - 0.2 - 0.01)])).toBeGreaterThan(399000);
  });

  it('the last payout with the fee coin passes after five keeper steps at 0.025 KAS', () => {
    expect(lastPay(0.3, 5, 0.025, 100)).toBeLessThan(SAFE_STORAGE_MASS);
    expect(lastPay(0.3, 5, 0.025, 0.25)).toBeLessThan(SAFE_STORAGE_MASS);
    // with 0.2 KAS the same run is over the margin, and one more step is refused by the node
    expect(lastPay(0.2, 5, 0.025, 100)).toBeGreaterThan(SAFE_STORAGE_MASS);
    expect(lastPay(0.2, 6, 0.025, 100)).toBeGreaterThan(MAX_STORAGE_MASS);
  });

  it('a 1 KAS deposit is light', () => {
    expect(storageMass([cov(0.3), p2pk(500)], [cov(1.3), cov(0.5), p2pk(500 - 1.5 - 0.01)])).toBeLessThan(150000);
  });
});
