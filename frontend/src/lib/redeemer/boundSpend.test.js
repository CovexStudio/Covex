import { describe, expect, it } from 'vitest';
import { parseBound, redeemEscrowBoundHex, redeemWinnerBoundHex } from './boundSpend.js';

const A = '11'.repeat(32);
const B = '22'.repeat(32);
const R = '33'.repeat(32);

describe('output-bound locks', () => {
  it('pays the named key and reads that key back', () => {
    const hex = redeemWinnerBoundHex(A, 10_000);
    const parsed = parseBound(hex);
    expect(parsed.winner).toBe(A);
    expect(parsed.fee).toBe(10_000);
  });

  it('reads both parties and the refund age', () => {
    const hex = redeemEscrowBoundHex({ partyA: A, partyB: B, refund: R, lockDaa: 144, feeSompi: 10_000 });
    const parsed = parseBound(hex);
    expect(parsed.partyA).toBe(A);
    expect(parsed.partyB).toBe(B);
    expect(parsed.refund).toBe(R);
    expect(parsed.minSequence).toBe(144);
    expect(parsed.fee).toBe(10_000);
  });
});
