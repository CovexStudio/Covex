import { describe, expect, it } from 'vitest';
import { addressTotal } from '../addressDisplay.js';

describe('Studio address display', () => {
  const read = { checked:true, address:'public address', coins:[] };
  it('only shows zero after a successful address observation', () => {
    expect(addressTotal(read)).toBe(0n);
    for (const patch of [{checked:false},{address:''},{address:null},{address:1},{address:'  '},{coins:null},{coins:[{}]}]) {
      expect(addressTotal({...read,...patch})).toBeNull();
    }
    expect(addressTotal(undefined)).toBeNull();
  });
  it('sums exact sompi without rounding or accepting an invalid partial balance', () => {
    const total = (...amounts) => addressTotal({...read,coins:amounts.map(sompi=>({sompi}))});
    expect(total('847500000','50000')).toBe(847550000n);
    expect(total('9007199254740993',1n)).toBe(9007199254740994n);
    for (const invalid of [-1,0.5,NaN,true,'12 KAS',9007199254740992]) {
      expect(total('847500000',invalid)).toBeNull();
    }
    expect(total('18446744073709551615',1n)).toBeNull();
  });
});
