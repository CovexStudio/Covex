import { describe, it, expect } from 'vitest';
import { coinTotal, unitAmount, guessQuote } from '../eventAmountDisplay.js';
import { kasText } from '../covenantGames.js';

describe('public event accounting', () => {
  const coin = value_sompi => ({current_coin: {value_sompi}});
  it('sums exact sompi, including values above safe integer precision', () => {
    expect(kasText(coinTotal([coin('9007199254740992'),coin('1')]))).toBe('90,071,992.54740993 KAS');
    expect(coinTotal([coin(0)])).toBe(0n);
    expect(coinTotal([])).toBe(0n);
  });
  it('does not replace missing, invalid or overflowing amounts with a zero', () => {
    for (const value of [undefined, null, false, 1.5, '2e3', '-1', 2**53, '18446744073709551616']) {
      expect(coinTotal([coin('30000'), coin(value)])).toBeNull();
      expect(unitAmount(value)).toBeNull();
    }
    expect(coinTotal([coin('18446744073709551615'),coin(1)])).toBeNull();
    expect(unitAmount('18446744073710')).toBeNull();
  });
  it('identifies script units and renders the whole quoted price exactly', () => {
    expect(unitAmount('0')).toBe(0n);
    expect(kasText(unitAmount('9007199255'))).toBe('90,071,992.55 KAS');
    expect(guessQuote('9',true)).toBe('0.0009');
    expect(guessQuote('9007199254740993',true)).toBe('900719925474.0993');
    expect(guessQuote(153,false)).toBe('1.53');
    expect(guessQuote(null,false)).toBeNull();
    expect(guessQuote(false,true)).toBeNull();
  });
});
