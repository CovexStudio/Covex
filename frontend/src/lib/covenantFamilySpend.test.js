import { describe, expect, it } from 'vitest';
import { CONTINUATION_CASES, describeContinuation } from './covenantFamilySpend.js';

describe('covenant family continuation', () => {
  it('pins both local engine accepts and keeps the page closed', () => {
    expect(CONTINUATION_CASES).toEqual([
      { fromAmount: 1000, toAmount: 1000 },
      { fromAmount: 1000, toAmount: 900 },
    ]);
    for (const pair of CONTINUATION_CASES) {
      const row = describeContinuation(pair);
      expect(row.accepted).toBe(true);
      expect(row.fundable).toBe(false);
      expect(row.broadcast).toBe(false);
      expect(row.redeemBytes).toBe(710);
      expect(row.dispatchTag).toBe('249d2ebf');
      expect(row.stateOffset).toBe(1);
      expect(row.stateLength).toBe(9);
      expect(row.reason).toContain('next output carries the same program with the new amount');
      expect(row.reason).toContain('not a broadcast');
      expect(row.reason).toContain('unsigned transaction');
      expect(row.reason).toContain('does not submit it');
      expect(row.witness).toBe('The witness is the amounts as 8-byte little-endian integers, then tag 249d2ebf, then the redeem.');
      expect(row.covenantIdNote).toContain('32 bytes of 0x07');
      expect(row.covenantIdNote).toContain('not a live UTXO');
    }
  });

  it('rejects an output amount of 1001 as above the input state', () => {
    const row = describeContinuation({ fromAmount: 1000, toAmount: 1001 });
    expect(row.accepted).toBe(false);
    expect(row.fundable).toBe(false);
    expect(row.broadcast).toBe(false);
    expect(row.reason).toContain('output amount is above the input state');
  });

  it('rejects an output amount of 800 when the stored state does not match', () => {
    const row = describeContinuation({ fromAmount: 1000, toAmount: 800 });
    expect(row.accepted).toBe(false);
    expect(row.fundable).toBe(false);
    expect(row.broadcast).toBe(false);
    expect(row.reason).toContain('output script state does not match the named amount');
  });
});
