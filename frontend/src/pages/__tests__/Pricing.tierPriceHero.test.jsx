import { describe, it, expect, vi } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

// THE PRICE BLOCK OF A TIER CARD, and the payment sheet's money words, for every state the
// backend can put a tier in since pricing moved to EUR (paid in KAS). Same constraint as the
// other Pricing tests: no jsdom, so the exported module-scope components are SSR-rendered with
// controlled props. The figures below are fixtures of the /api/tiers shape, not prices this
// test claims; the words are what a customer reads.
//
// Pricing imports useWallet from WalletContext, which pulls a wasm module graph Node cannot
// resolve, so it is stubbed exactly as Pricing.mobilePayment.test.jsx stubs it.
vi.mock('../../components/WalletContext', () => ({
  useWallet: () => ({ address: null, sendPayment: vi.fn(), DevConnectPanel: () => null }),
}));
vi.mock('../../components/LazyQRCode', () => ({
  default: (props) => React.createElement('div', { 'data-marker': 'qr-stub', 'data-qr-value': props.value }),
}));

const { TierPriceHero, PaymentConfirmationView } = await import('../Pricing.jsx');
const { readTierQuote } = await import('../../lib/tierQuote.js');

const text = (html) => html.replace(/<[^>]+>/g, '');

const EUR_BODY = {
  tiers: [
    { name: 'EXPLORER', currency: 'EUR', price_eur: 0, list_eur: null, price_kas: 0, price_sompi: 0 },
    { name: 'PRO', currency: 'EUR', price_eur: 20, list_eur: 50, price_kas: 702.99, price_sompi: 70299000000 },
    { name: 'MAX', currency: 'EUR', price_eur: 20, list_eur: null, price_kas: 702.99, price_sompi: 70299000000 },
  ],
  currency: 'EUR',
  on_sale: true,
  rate: { status: 'fresh', eur_per_kas: 0.02845, source: 'x', fetched_at: 1700000000, stale: false },
  quote_valid_until: 1700003600,
};

// What the page's useMemo builds for a card from the body: the served tier joined to the
// page's own product copy, plus the rate and validity the sheet needs.
function cardTier(body, id, name) {
  const q = readTierQuote(body);
  const served = q.byName[name];
  return {
    id,
    name,
    accent: '#E8AF34',
    price: served ? served.priceKas : null,
    currency: served ? served.currency : 'KAS',
    priceEur: served ? served.priceEur : null,
    listEur: served ? served.listEur : null,
    rateEurPerKas: q.rate.eurPerKas,
    quoteValidUntil: q.quoteValidUntil,
  };
}

const hero = (tier, validitySpan = '30 days') =>
  renderToStaticMarkup(React.createElement(TierPriceHero, { tier, validitySpan }));

describe('TierPriceHero: the card states the euro price, the KAS figure at the rate, and the list price', () => {
  it('EUR with a fresh rate: "EUR 20 per month", the struck list price, and the KAS line', () => {
    const html = hero(cardTier(EUR_BODY, 'PRO', 'PRO'));
    expect(html).toContain('data-price-state="eur"');
    expect(text(html)).toContain('EUR 20 per month');
    expect(html).toMatch(/<s[^>]*>EUR 50<\/s>/);
    expect(text(html)).toContain('= 702.99 KAS at the current rate (refreshed every 5 minutes)');
    expect(text(html)).toContain('one payment, 30 days');
  });

  it('describes the actual duration if it changes and omits the monthly claim when unknown', () => {
    const tier = cardTier(EUR_BODY, 'PRO', 'PRO');
    for (const period of ['1 day', '14 days', '90 days', null]) {
      const copy = text(hero(tier, period));
      expect(copy).not.toContain('per month');
      expect(copy).toContain('EUR 20');
      if (period) expect(copy).toContain('one payment, ' + period);
    }
  });

  it.each([['1 day','per day'],['7 days','per week'],['365 days','per year']])('prices a period of %s using the served duration', (period, label) => {
    const copy = text(hero(cardTier(EUR_BODY, 'PRO', 'PRO'), period));
    expect(copy).toContain('EUR 20 ' + label);
    expect(copy).toContain('one payment, ' + period);
  });

  it('EUR with no list price served: no struck figure at all', () => {
    const html = hero(cardTier(EUR_BODY, 'MAX', 'MAX'));
    // NOT toContain('<s'): that substring also matches every <span>, so it can never pass.
    // /<s[\s>]/ matches the struck element and nothing else, and the served-list-price test
    // above proves it fires when a struck figure IS rendered.
    expect(html).not.toMatch(/<s[\s>]/);
    expect(text(html)).toContain('EUR 20 per month');
  });

  it('EUR with no fresh rate: the euro price is shown, the KAS amount is said to be unavailable, never a number', () => {
    const body = { ...EUR_BODY, tiers: [{ name: 'PRO', currency: 'EUR', price_eur: 20, list_eur: 50, price_kas: null, price_sompi: null }], rate: { status: 'unavailable' }, quote_valid_until: null };
    const html = hero(cardTier(body, 'PRO', 'PRO'));
    expect(html).toContain('data-price-state="eur-no-rate"');
    expect(text(html)).toContain('EUR 20 per month');
    expect(text(html)).toContain('KAS amount unavailable right now');
    expect(text(html)).not.toMatch(/[0-9] KAS/);
  });

  it('KAS-priced: the bare figure and unit, unchanged from before euro pricing', () => {
    const body = { tiers: [{ name: 'PRO', currency: 'KAS', price_kas: 1, price_sompi: 100000000 }], currency: 'KAS', rate: { status: 'not_applicable' } };
    const html = hero(cardTier(body, 'PRO', 'PRO'));
    expect(html).toContain('data-price-state="kas"');
    expect(text(html)).toContain('1KAS');
    expect(text(html)).not.toContain('EUR');
    expect(text(html)).toContain('one payment, 30 days');
  });

  it('free and unknown: Free reads 0 KAS, "--" when unknown, with no euro figure', () => {
    const free = hero(cardTier(EUR_BODY, 'FREE', 'EXPLORER'));
    expect(free).toContain('data-price-state="free"');
    expect(text(free)).toContain('0KAS');
    expect(text(free)).not.toContain('one payment');
    expect(text(free)).not.toContain('free forever');
    expect(text(free)).not.toContain('EUR');
    expect(free).toContain('text-4xl');
    const unknown = hero({ id: 'PRO', name: 'PRO', price: null, currency: 'KAS', priceEur: null });
    expect(unknown).toContain('data-price-state="unknown"');
    expect(text(unknown)).toContain('--');
    expect(text(unknown)).toContain('price unavailable right now');
  });
});

describe('PaymentConfirmationView: the sheet states the KAS figure with the euro price, the rate and the quote validity', () => {
  it('for a euro-priced tier', () => {
    const html = renderToStaticMarkup(
      React.createElement(PaymentConfirmationView, {
        tier: cardTier(EUR_BODY, 'PRO', 'PRO'),
        onCancel: () => {},
        validitySecs: 2592000,
      })
    );
    expect(html).toContain('702.99 KAS (EUR 20 at 0.02845 EUR/KAS, quote valid until 23:13 UTC)');
    // the summary carries the KAS price; the exact amount comes from the intent.
    expect(html).toContain('702.99 KAS');
  });

  it('for a KAS-priced tier the sheet says the bare figure', () => {
    const html = renderToStaticMarkup(
      React.createElement(PaymentConfirmationView, {
        tier: { id: 'PRO', name: 'PRO', price: 1, accent: '#E8AF34' },
        onCancel: () => {},
      })
    );
    expect(html).toContain('Pro, 1 KAS');
    expect(html).not.toContain('EUR');
  });
});
