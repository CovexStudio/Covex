import { describe, expect, it } from 'vitest';
import {
  describeFamilySpend,
  encodeAmountWitness,
  readStateAmount,
  redeemWithAmount,
  toHex,
} from './covenantSpendBytes.js';

describe('amount-state spend bytes', () => {
  it('pushes one amount and then the dispatch tag', () => {
    expect(toHex(encodeAmountWitness([900]))).toBe('08840300000000000004249d2ebf');
    expect(toHex(encodeAmountWitness([400, 600]))).toBe('109001000000000000580200000000000004249d2ebf');
  });

  it('reads and replaces the 9-byte state span', () => {
    const redeem = new Uint8Array(20);
    redeem[1] = 8;
    redeem.set([0xe8, 0x03], 2);
    expect(readStateAmount(redeem)).toBe(1000);
    const next = redeemWithAmount(redeem, 900);
    expect(readStateAmount(next)).toBe(900);
    expect(redeem[2]).toBe(0xe8);
  });

  it('marks the four engine-accepted shapes and refuses a larger output', () => {
    for (const shape of [
      { inputAmounts: [1000], outputAmounts: [1000] },
      { inputAmounts: [1000], outputAmounts: [900] },
      { inputAmounts: [1000], outputAmounts: [400, 600] },
      { inputAmounts: [500, 500], outputAmounts: [1000] },
    ]) {
      const row = describeFamilySpend(shape);
      expect(row.accepted).toBe(true);
      expect(row.fundable).toBe(false);
      expect(row.broadcast).toBe(false);
      expect(row.covenantId).toBe('07'.repeat(32));
    }
    const high = describeFamilySpend({ inputAmounts: [1000], outputAmounts: [1001] });
    expect(high.accepted).toBe(false);
    expect(high.reason).toContain('above the input state');
  });
});
