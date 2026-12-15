import { describe, it, expect } from 'vitest';
import { spendFeeCeiling, spendFeeWithinBound, storageMass, computeMassForShape, FEE_CEILING_SOMPI } from '../spendFeeBound.js';

const singlesigRedeem = '20' + '11'.repeat(32) + 'ac';
const plan = (over = {}) => ({
  redeem_hex: singlesigRedeem,
  payload_hex: '636f7665782d703273682d7370656e64',
  input: { amount_sompi: '100000000' },
  fee_sompi: '275875',
  output_amount_sompi: String(100000000 - 275875),
  ...over,
});

describe('spend fee bound', () => {
  it('prices a one key redeem the way the server does', () => {
    const m = computeMassForShape([[66n + 96n + 34n + 3n, 1n]], [35n, 35n], 16n);
    expect(m).toBe(2207n);
  });
  it('accepts the server fee for the 1 KAS redeems that the old 100000 cap refused', () => {
    const r = spendFeeWithinBound(plan(), 1);
    expect(r.ok).toBe(true);
    expect(r.ceiling > 275875n).toBe(true);
  });
  it('accepts a time lock and a relative lock redeem of the same coins', () => {
    const tl = '04' + 'aa'.repeat(4) + 'b07520' + '11'.repeat(32) + 'ac';
    expect(spendFeeWithinBound(plan({ redeem_hex: tl, fee_sompi: '278000', output_amount_sompi: String(100000000 - 278000) }), 1).ok).toBe(true);
  });
  it('refuses a fee above the shape price', () => {
    expect(spendFeeWithinBound(plan({ fee_sompi: '390000' }), 1).ok).toBe(false);
  });
  it('never allows more than the ceiling', () => {
    const big = 'ab'.repeat(9000);
    expect(spendFeeCeiling(plan({ redeem_hex: big }), 20)).toBe(FEE_CEILING_SOMPI);
    expect(spendFeeWithinBound(plan({ redeem_hex: big, fee_sompi: '450000' }), 20).ok).toBe(false);
  });
  it('counts a covenant output twice in storage mass', () => {
    const one = storageMass([100000000n], [{ amount: 1000000n }]);
    const two = storageMass([100000000n], [{ amount: 1000000n, covenant: true }]);
    expect(two > one).toBe(true);
  });
  it('refuses a zero or negative fee', () => {
    expect(spendFeeWithinBound(plan({ fee_sompi: '0' }), 1).ok).toBe(false);
  });
});
