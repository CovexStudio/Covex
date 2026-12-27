import { describe, expect, it } from 'vitest';
import { availableTierPrice, readTierQuote } from '../tierQuote.js';

const row = { name: 'PRO', currency: 'KAS', price_kas_exact: '0.00000001', price_sompi_exact: '1' };
const sale = { currency: 'KAS', on_sale: true, tiers: [row] };
const read = body => availableTierPrice(readTierQuote(body), 'PRO', 123);

describe('payment eligibility on every placement surface', () => {
  it('accepts a fixed quote with suppressed numeric aliases', () => {
    expect(read({ ...sale, tiers: [{ ...row, price_kas: null, price_sompi: null }],
      rate: {status:'not_applicable', stale:null}, quote_valid_until:null })).toBe('0.00000001');
  });
  it.each([undefined, null, 'USD', 'kas', 3])('rejects unknown currency %s even on both fields', currency => {
    expect(read({...sale, currency, tiers: [{...row, currency}]})).toBeNull();
    expect(read({...sale, tiers: [{...row, currency}]})).toBeNull();
    expect(read({...sale, currency})).toBeNull();
  });
  it.each([undefined, null, 'false', 0, 'true', {}])('requires explicit sale permission instead of %s', on_sale => {
    expect(read({...sale, on_sale})).toBeNull();
  });
  it.each([{network:'simnet'}, {success:false}, {ok:0}, {available:false}, {error:'closed'}, {stale:true}])(
    'rejects conflicting status %o on either level', status => {
      expect(read({...sale,...status})).toBeNull();
      expect(read({...sale,tiers:[{...row,...status}]})).toBeNull();
    });
  const euro = { ...sale, currency:'EUR', quote_valid_until:150, tiers:[{...row,currency:'EUR',price_eur:1}] };
  const rate = {status:'fresh',eur_per_kas:1,stale:false};
  it.each([null, 'false', 'true', 0, 1, true])('case %# rejects stale or ambiguous EUR freshness %s', stale => {
    expect(read({...euro,rate})).toBe('0.00000001');
    expect(read({...euro,rate:{...rate,stale}})).toBeNull();
  });
  it('does not link object prototype values as tiers', () => {
    const quote = readTierQuote({...sale, tiers:[{...row,name:'__proto__'}]});
    expect(quote.byName.priceKas).toBeUndefined();
  });
});

describe('rate and quote have distinct deadlines', () => {
  const euro = { ...sale, currency:'EUR', quote_valid_until:3700, tiers:[{...row,currency:'EUR',price_eur:1}] };
  function price(fetched_at, now) {
    const rate = {status:'fresh',eur_per_kas:1,stale:false,fetched_at};
    return availableTierPrice(readTierQuote({...euro,rate}),'PRO',now);
  }
  it('allows the last fresh second and refuses new orders in the remaining verification window', () => {
    expect(price(100,1900)).toBe('0.00000001');
    expect(price(100,1901)).toBeNull();
    expect(price(3000,3700)).toBeNull();
  });
  it.each([null, '100', 0, -1, 100.5, 1920])('rejects unreliable rate times (%o)', stamp => {
    expect(price(stamp,1900)).toBeNull();
  });
});
