import { describe, it, expect } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import TierTransparency from '../TierTransparency.jsx';
import { readTierQuote } from '../../lib/tierQuote.js';

// TierTransparency is the single authoritative statement of the honesty rule:
// building any covenant is free; paid adds only Explorer placement, never a
// technical capability. These tests
// pin the exact load-bearing copy and the tier-reflecting line so the message
// cannot silently drift (the same component renders in the Terminal and on Pricing).

describe('TierTransparency', () => {
  it('presents the product rule as a text-only editorial ledger', () => {
    const html = renderToStaticMarkup(<TierTransparency />);
    // Declutter pass: the ledger no longer repeats the Pricing hero or the tier cards.
    // 2026-12-24 storage upgrade: the ledger now explains reusable storage and expiry.
    expect(html).toContain('How reusable storage and expiry work.');
    expect(html).toContain('Every Studio tool stays free on every tier.');
    expect(html).not.toContain('Build freely. Pay only for placement.');
    expect(html).not.toContain('One clear product rule');
    expect(html).not.toContain('Every technical creation tool is available on Free.');
    expect(html).not.toContain('Paid tiers change where a covenant appears');
    expect(html).toContain('Space returns automatically when an event settles and leaves Covex.');
    expect(html).toContain('Existing live events stay online if a paid plan ends.');
    expect(html).toContain('Compile, test, and fund any covenant in Build, then design and publish its interface in Studio on any plan.');
    expect(html).toContain('Paid tiers add reusable storage and Explore placement only');
    expect(html).not.toContain('Closed locks stay closed');
            expect(html).not.toContain('Builder</dt>');
    expect(html).not.toContain('Lists above Builder. Inside PRO, locked KAS comes before a newer row.');
    expect(html).not.toContain('Lists above every other tier. Inside MAX, locked KAS comes before a newer row.');
    expect(html).toContain('Plan terms');
    expect(html).toContain('Paid storage replaces the 5 MB Free allowance during the active term');
    expect(html).not.toContain('>01<');
    expect(html).not.toContain('>04<');
    expect(html).not.toContain('<svg');
    expect(html).not.toContain('template library');
  });

  it('renders no wallet verdict before a status has actually been read', () => {
    const html = renderToStaticMarkup(<TierTransparency />);
    expect(html).not.toContain('Your tier: FREE');
    expect(html).not.toContain('data-tier-state');
  });

  it('uses the API-backed status notice as the only wallet verdict', () => {
    const html = renderToStaticMarkup(<TierTransparency paidStatus={{
      highest_tier: 'PRO',
      status: 'active',
      expires_at_iso: '2026-10-20T12:00:00Z',
      expires_in_secs: 86400,
      validity_secs: 2592000,
    }} />);
    expect(html).toContain('Your PRO tier is active');
    expect(html).toContain('data-tier-state="active"');
    expect(html).not.toContain('Your tier: FREE');
  });

  it('states the Kaspa and arbitrary recovery boundaries', () => {
    const html = renderToStaticMarkup(<TierTransparency />);
    expect(html).toContain('Tier first, then verified locked KAS.');
    expect(html).toContain('Covex never takes a cut of event funds and never holds keys.');
    expect(html).toContain('Paying never changes a covenant, its rules, its Details, or what the wallet will sign.');
    expect(html).toContain('Existing covenants and participant funds stay independent of your plan');
    expect(html).not.toContain('passes its current Kaspa preflight');
    expect(html).not.toContain('mainnet preflight');
    expect(html).not.toContain('A compiled SilverScript redeem on Build does not fund.');
    expect(html).not.toContain('recovery-only');
    expect(html).not.toContain('Kaspa markets remain recovery-only');
    expect(html).not.toContain('Mainnet markets remain recovery-only');
    expect(html).not.toContain('Covex will not broadcast');
  });

  it('states how a euro price becomes a KAS amount only from a tiers body it was handed', () => {
    // The shape backend/src/covenant_types.rs payload_for serves for a euro file with a fresh
    // rate; the figures are a fixture, not a price this test claims.
    const quote = readTierQuote({
      tiers: [{ name: 'PRO', currency: 'EUR', price_eur: 20, list_eur: 50, price_kas: 702.99, price_sompi: 70299000000 }],
      currency: 'EUR',
      on_sale: true,
      rate: { status: 'fresh', eur_per_kas: 0.02845, source: 'x', fetched_at: 1700000000, stale: false },
      quote_valid_until: 1700003600,
    });
    const html = renderToStaticMarkup(<TierTransparency tierQuote={quote} />);
    expect(html).toContain('Paid tiers are priced in EUR and paid in KAS.');
    expect(html).toContain('0.02845 EUR/KAS');
    expect(html).toContain('refreshed every 5 minutes');
    expect(html).toContain('honoured until 23:13 UTC');

    // No body, or a KAS-priced body: not a word about currency or a rate.
    for (const q of [null, readTierQuote({ tiers: [{ name: 'PRO', currency: 'KAS', price_kas: 1 }], currency: 'KAS', rate: { status: 'not_applicable' } })]) {
      const bare = renderToStaticMarkup(<TierTransparency tierQuote={q} />);
      expect(bare).not.toContain('EUR and KAS.');
      expect(bare).not.toContain('EUR/KAS');
    }
  });

  it('contains no em dash or en dash anywhere in the rendered output', () => {
    const html = renderToStaticMarkup(<TierTransparency />);
    // Reference the dash code points (not the literal glyphs) so this test file
    // itself stays byte-clean under the strict em-dash gate.
    const EM_DASH = String.fromCharCode(0x2014);
    const EN_DASH = String.fromCharCode(0x2013);
    expect(html.includes(EM_DASH)).toBe(false);
    expect(html.includes(EN_DASH)).toBe(false);
  });
});
