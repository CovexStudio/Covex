import { describe, expect, it } from 'vitest';
import { deployDebitQuote, exactKasFromSompi, lockedSompiFromKas } from '../deployQuote';

const PLAN = {
  fee_sompi: 447000,
  inputs: [{ amount_sompi: 101447000 }],
  outputs: [
    { value_sompi: 100000000 },
    { value_sompi: 1000000 },
  ],
};

describe('deployDebitQuote', () => {
  it('shows a fee whose debit is the locked amount plus that fee', () => {
    const quote = deployDebitQuote(PLAN, 100000000);
    expect(quote.feeSompi).toBe('447000');
    expect(quote.debitSompi).toBe('100447000');
    expect(exactKasFromSompi(quote.feeSompi)).toBe('0.00447000');
    expect(exactKasFromSompi(quote.debitSompi)).toBe('1.00447000');
  });

  it('counts sompi that a dropped change folded into the fee', () => {
    const dusty = {
      fee_sompi: 447000,
      inputs: [{ amount_sompi: 100447100 }],
      outputs: [{ value_sompi: 100000000 }],
    };
    const quote = deployDebitQuote(dusty, 100000000);
    expect(quote.feeSompi).toBe('447100');
    expect(quote.debitSompi).toBe('100447100');
    expect(BigInt(quote.debitSompi) - BigInt(quote.stakeSompi)).toBe(BigInt(quote.feeSompi));
  });

  it('refuses a lock output that is not the amount about to be signed', () => {
    expect(() => deployDebitQuote(PLAN, 200000000)).toThrow(/lock output/);
  });

  it('reads the locked amount from the broadcast answer without a float', () => {
    expect(lockedSompiFromKas(1)).toBe(100000000n);
    expect(lockedSompiFromKas('1.0')).toBe(100000000n);
    expect(lockedSompiFromKas('1.00447000')).toBe(100447000n);
  });
});
