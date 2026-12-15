import { describe, it, expect } from 'vitest';
import { addressOnlySompi } from '../EventDetails.jsx';

describe('Details coins total counts each coin once', () => {
  it('skips an address coin that is already a followed coin', () => {
    const at = { PriceEvent: [{ txid: 'AA', index: 0, amount: '300000000' }, { txid: 'bb', index: 1, amount: '50000000' }] };
    const coins = [{ txid: 'aa', index: 0, value: '300000000' }];
    expect(addressOnlySompi(at, coins)).toBe(50000000n);
  });
  it('counts every address coin when nothing is followed', () => {
    expect(addressOnlySompi({ A: [{ txid: 'x', index: 0, amount: '7' }], B: null }, [])).toBe(7n);
  });
});
