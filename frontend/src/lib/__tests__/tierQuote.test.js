import { describe, it, expect } from 'vitest';
import {
  readTierQuote,
  formatKasPrice,
  formatEur,
  formatRate,
  formatUtcTime,
  tierPriceWords,
  quoteRateWords,
  RATE_REFRESH_NOTE,
} from '../tierQuote.js';

// THE ONE READER OF /api/tiers. Every surface that shows a price renders these words, so what
// is pinned here is what the pricing cards, the payment sheet and the terminal will say for
// each state the backend can be in. The bodies below are the shapes backend/src/covenant_types.rs
// payload_for serves (its own tests pin them from the other side).

const EUR_BODY = {
  tiers: [
    { name: 'EXPLORER', currency: 'EUR', price_eur: 0, list_eur: null, price_kas: 0, price_sompi: 0 },
    { name: 'BUILDER', currency: 'EUR', price_eur: 20, list_eur: 50, price_kas: 702.99, price_sompi: 70299000000 },
    { name: 'PRO', currency: 'EUR', price_eur: 20, list_eur: 50, price_kas: 702.99, price_sompi: 70299000000 },
    { name: 'MAX', currency: 'EUR', price_eur: 20, list_eur: 50, price_kas: 702.99, price_sompi: 70299000000 },
  ],
  currency: 'EUR',
  on_sale: true,
  rate: { status: 'fresh', eur_per_kas: 0.02845, source: 'a public index', fetched_at: 1700000000, stale: false },
  quote_valid_until: 1700003600,
};

const EUR_NO_RATE_BODY = {
  tiers: [
    { name: 'EXPLORER', currency: 'EUR', price_eur: 0, list_eur: null, price_kas: 0, price_sompi: 0 },
    { name: 'PRO', currency: 'EUR', price_eur: 20, list_eur: 50, price_kas: null, price_sompi: null },
  ],
  currency: 'EUR',
  on_sale: true,
  rate: { status: 'unavailable', eur_per_kas: null, source: 'a public index', fetched_at: null, stale: null },
  quote_valid_until: null,
};

const KAS_BODY = {
  tiers: [
    { name: 'EXPLORER', currency: 'KAS', price_eur: null, list_eur: null, price_kas: 0, price_sompi: 0 },
    { name: 'PRO', currency: 'KAS', price_eur: null, list_eur: null, price_kas: 1, price_sompi: 100000000 },
  ],
  currency: 'KAS',
  on_sale: true,
  rate: { status: 'not_applicable' },
  quote_valid_until: null,
};

const OFF_SALE_BODY = {
  tiers: [{ name: 'PRO', currency: 'EUR', price_eur: null, list_eur: null, price_kas: null, price_sompi: null }],
  currency: 'EUR',
  on_sale: false,
  rate: { status: 'unavailable' },
  quote_valid_until: null,
};

describe('readTierQuote reads every state the backend can serve', () => {
  it('reads the euro body with a fresh rate', () => {
    const q = readTierQuote(EUR_BODY);
    expect(q.currency).toBe('EUR');
    expect(q.onSale).toBe(true);
    expect(q.rate).toEqual({ status: 'fresh', eurPerKas: 0.02845, fetchedAt: 1700000000, stale: false, source: 'a public index' });
    expect(q.quoteValidUntil).toBe(1700003600);
    expect(q.byName.PRO).toEqual({ name: 'PRO', currency: 'EUR', priceEur: 20, listEur: 50, priceKas: 702.99, priceSompi: 70299000000 });
    expect(q.byName.EXPLORER.priceKas).toBe(0);
    expect(q.byName.EXPLORER.listEur).toBeNull();
  });

  it('reads a euro body with no rate as known euro prices and unknown KAS figures', () => {
    const q = readTierQuote(EUR_NO_RATE_BODY);
    expect(q.rate.status).toBe('unavailable');
    expect(q.rate.eurPerKas).toBeNull();
    expect(q.byName.PRO.priceEur).toBe(20);
    expect(q.byName.PRO.priceKas).toBeNull();
    expect(q.byName.EXPLORER.priceKas).toBe(0);
  });

  it('reads the KAS body unchanged', () => {
    const q = readTierQuote(KAS_BODY);
    expect(q.currency).toBe('KAS');
    expect(q.rate.status).toBe('not_applicable');
    expect(q.byName.PRO).toEqual({ name: 'PRO', currency: 'KAS', priceEur: null, listEur: null, priceKas: 1, priceSompi: 100000000 });
  });

  it('reads an off-sale body as nothing priced, and a strange body as nothing at all', () => {
    const q = readTierQuote(OFF_SALE_BODY);
    expect(q.onSale).toBe(false);
    expect(q.byName.PRO.priceKas).toBeNull();
    expect(q.byName.PRO.priceEur).toBeNull();
    for (const body of [null, undefined, {}, { tiers: 'nope' }, { tiers: [{}] }, 'text']) {
      const r = readTierQuote(body);
      expect(Object.keys(r.byName)).toEqual([]);
      expect(r.rate.status).toBe('unavailable');
    }
  });

  it('never turns a string price into a number', () => {
    const q = readTierQuote({ tiers: [{ name: 'PRO', currency: 'EUR', price_eur: '20', price_kas: '702.99' }] });
    expect(q.byName.PRO.priceEur).toBeNull();
    expect(q.byName.PRO.priceKas).toBeNull();
  });
});

describe('the formatters state figures the way the page states them', () => {
  it('formats KAS, euros, the rate and the UTC clock', () => {
    expect(formatKasPrice(1)).toBe('1');
    expect(formatKasPrice(702.99)).toBe('702.99');
    expect(formatKasPrice(null)).toBeNull();
    expect(formatEur(20)).toBe('EUR 20');
    expect(formatEur(19.99)).toBe('EUR 19.99');
    expect(formatEur(20.005)).toBe('EUR 20.01');
    expect(formatEur(null)).toBeNull();
    expect(formatRate(0.02845)).toBe('0.02845');
    expect(formatRate(0.028450410)).toBe('0.02845');
    expect(formatRate(0.05)).toBe('0.05');
    expect(formatRate(1)).toBe('1');
    expect(formatRate(0)).toBeNull();
    expect(formatRate(null)).toBeNull();
    expect(formatUtcTime(1700003600)).toBe('23:13 UTC');
    expect(formatUtcTime(0)).toBe('00:00 UTC');
    expect(formatUtcTime(null)).toBeNull();
  });
});

describe('tierPriceWords: the same words on every surface', () => {
  const quote = readTierQuote(EUR_BODY);
  const tierFrom = (q, name) => ({ ...q.byName[name], rateEurPerKas: q.rate.eurPerKas, quoteValidUntil: q.quoteValidUntil });

  it('says the euro price per month, the KAS figure at the current rate, and the struck list price', () => {
    const w = tierPriceWords(tierFrom(quote, 'PRO'), quote);
    expect(w.currency).toBe('EUR');
    expect(w.heading).toBe('EUR 20 per month');
    expect(w.list).toBe('EUR 50');
    expect(w.kasLine).toBe(`= 702.99 KAS at the current rate (${RATE_REFRESH_NOTE})`);
    expect(RATE_REFRESH_NOTE).toBe('refreshed every 5 minutes');
    expect(w.kasNote).toBeNull();
    expect(w.sendLine).toBe('Send exactly 702.99 KAS (EUR 20 at 0.02845 EUR/KAS, quote valid until 23:13 UTC)');
    expect(w.amount).toBe('702.99 KAS (EUR 20 at 0.02845 EUR/KAS, quote valid until 23:13 UTC)');
  });

  it('reads the rate and the validity off the tier object alone when no quote is passed', () => {
    const w = tierPriceWords(tierFrom(quote, 'MAX'));
    expect(w.sendLine).toBe('Send exactly 702.99 KAS (EUR 20 at 0.02845 EUR/KAS, quote valid until 23:13 UTC)');
  });

  it('shows no list price when it is not above the price', () => {
    const w = tierPriceWords({ ...tierFrom(quote, 'PRO'), listEur: 20 }, quote);
    expect(w.list).toBeNull();
    expect(tierPriceWords({ ...tierFrom(quote, 'PRO'), listEur: null }, quote).list).toBeNull();
  });

  it('with no fresh rate it states the euro price and says the KAS amount is unavailable, never a number', () => {
    const q = readTierQuote(EUR_NO_RATE_BODY);
    const w = tierPriceWords(tierFrom(q, 'PRO'), q);
    expect(w.heading).toBe('EUR 20 per month');
    expect(w.list).toBe('EUR 50');
    expect(w.kasLine).toBeNull();
    expect(w.kasNote).toBe('KAS amount unavailable right now');
    expect(w.sendLine).toBeNull();
    expect(w.amount).toBeNull();
  });

  it('for a KAS-priced tier the words are the bare figure, unchanged from before euro pricing', () => {
    const q = readTierQuote(KAS_BODY);
    const w = tierPriceWords(tierFrom(q, 'PRO'), q);
    expect(w.currency).toBe('KAS');
    expect(w.heading).toBe('1 KAS');
    expect(w.list).toBeNull();
    expect(w.kasLine).toBeNull();
    expect(w.sendLine).toBe('Send exactly 1 KAS');
    expect(w.amount).toBe('1 KAS');
    // The payment sheet's legacy tier object carries `price`, not `priceKas`; it reads too.
    expect(tierPriceWords({ id: 'PRO', name: 'PRO', price: 1000 }).amount).toBe('1,000 KAS');
  });

  it('an off-sale tier has no words that could be mistaken for a price', () => {
    const q = readTierQuote(OFF_SALE_BODY);
    const w = tierPriceWords(tierFrom(q, 'PRO'), q);
    expect(w.heading).toBeNull();
    expect(w.sendLine).toBeNull();
    expect(w.amount).toBeNull();
    expect(w.kasNote).toBe('price unavailable right now');
  });
});

describe('quoteRateWords: the transparency line on how a euro price becomes a KAS amount', () => {
  it('names the rate, the refresh cadence and the instant the figures stop being honoured', () => {
    const w = quoteRateWords(readTierQuote(EUR_BODY));
    expect(w).toBe(
      `Paid tiers are priced in EUR and paid in KAS. The KAS figures shown were made at 0.02845 EUR/KAS (${RATE_REFRESH_NOTE}) and are honoured until 23:13 UTC; after that the figure is remade at the rate then in force.`
    );
  });

  it('says plainly that nothing can be bought while the rate is unavailable or stale', () => {
    const unavailable = quoteRateWords(readTierQuote(EUR_NO_RATE_BODY));
    expect(unavailable).toContain('priced in EUR and paid in KAS');
    expect(unavailable).toContain('exchange rate is unavailable right now');
    expect(unavailable).toContain('nothing can be bought');
    expect(unavailable).not.toMatch(/[0-9]+(\.[0-9]+)? EUR\/KAS/);
    const stale = quoteRateWords(readTierQuote({ ...EUR_BODY, rate: { ...EUR_BODY.rate, status: 'stale', stale: true } }));
    expect(stale).toContain('too old to quote from');
    expect(stale).toContain('nothing can be bought');
  });

  it('has nothing to say for a KAS-priced body or for no body at all', () => {
    expect(quoteRateWords(readTierQuote(KAS_BODY))).toBeNull();
    expect(quoteRateWords(readTierQuote(null))).toBeNull();
    expect(quoteRateWords(null)).toBeNull();
    expect(quoteRateWords(undefined)).toBeNull();
  });
});
