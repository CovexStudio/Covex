import { describe, it, expect } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import TierStatusNotice from '../TierStatusNotice.jsx';
import TierTransparency from '../TierTransparency.jsx';
import { entitledTier, readTierStatus, formatValiditySpan } from '../../lib/paidStatus.js';

// WHAT THIS FILE PINS, and why it exists.
//
// The backend bounds a paid tier to `validity_secs` and reports the result on every
// /api/paid-status call. The storefront did not say so: it called the payment one-time in
// three places, named no period anywhere in the product or the API docs, and both
// consuming surfaces collapsed every non-active answer to FREE, so a tier that had
// lapsed looked exactly like a backend outage. That is money taken for a promise the
// product did not state.
//
// Two properties are pinned here, and both were red before this change:
//
//   1. NO shipped Covex-tier surface claims a payment happens once without also stating
//      that the benefits it buys run for a validity period and then lapse.
//   2. The three status values a customer can land on render DIFFERENTLY, and the
//      unavailable one never renders as free and never renders as expired.
//
// DELIBERATELY OUT OF SCOPE: frontend/src/lib/puckConfig.jsx. Its "one-time" strings are
// the DEFAULT CONTENT OF A STARTER TEMPLATE, describing a CREATOR's own membership pass
// sold from their own covenant page. That copy is the creator's product description, not
// a statement about Covex billing, and Covex's validity window does not apply to it.
// Rewriting a creator's product copy to describe Covex's own terms would be a different
// and worse dishonesty, so those strings are left exactly as they are.

const read = (rel) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');

// Every shipped surface that describes a COVEX tier to a customer or an integrator.
const TIER_SURFACES = {
  'pages/Pricing.jsx': read('../../pages/Pricing.jsx'),
  'components/CovexTerminal.jsx': read('../CovexTerminal.jsx'),
  'lib/shareCards.js': read('../../lib/shareCards.js'),
  'components/TierTransparency.jsx': read('../TierTransparency.jsx'),
  'components/TierStatusNotice.jsx': read('../TierStatusNotice.jsx'),
  'pages/CovenantStudio.jsx': read('../../pages/CovenantStudio.jsx'),
  'pages/Whitepaper.jsx': read('../../pages/Whitepaper.jsx'),
  'lib/paidStatus.js': read('../../lib/paidStatus.js'),
  'README.md': read('../../../../README.md'),
};

// The claim shape that is banned on those surfaces: a payment described as one-time and
// attached to a tier or to KAS, which is the exact wording that told a customer the thing
// they bought does not end.
const ONE_TIME_TIER_CLAIM = /one[-\s]?time\s+(kas\s+)?(payment|payments|tier|tiers)/i;
const FLAT_ONE_TIME = /\bflat\s+one[-\s]?time\b/i;

// What counts as stating the period: naming the lapse, naming the validity period, or
// naming the wire field the number is read from.
const VALIDITY_DISCLOSURE = /lapse|validity period|validity_secs|validitySecs/i;

// A hardcoded window length would be a second copy of a backend constant, free to drift.
// The number must be read off the wire. Matched per line and only where the line is also
// talking about the tier window, so an unrelated duration elsewhere in a large page (the
// archival-flag comment in CovenantStudio.jsx, for one) is not a false positive.
const HARDCODED_WINDOW = /\b(30\s*[- ]?\s*days?|thirty\s+days?|2592000)\b/i;
const TIER_WINDOW_CONTEXT = /tier|validity|lapse|placement|premium template|paid[-_ ]status/i;

describe('shipped Covex-tier surfaces disclose the validity period', () => {
  for (const [name, src] of Object.entries(TIER_SURFACES)) {
    it(`${name} makes no bare one-time claim about a Covex tier`, () => {
      const bare = src.match(ONE_TIME_TIER_CLAIM) || src.match(FLAT_ONE_TIME);
      expect(bare && bare[0], `${name} still sells a Covex tier as a one-time payment`).toBeFalsy();
    });

    it(`${name} states that the benefits run for a validity period and then lapse`, () => {
      expect(
        VALIDITY_DISCLOSURE.test(src),
        `${name} describes a Covex tier but never says the benefits lapse`
      ).toBe(true);
    });
  }

  // The frontend must never carry its own copy of the window length. README is exempt:
  // it is documentation and quotes the served value together with the endpoint a reader
  // can call to check it, which is this repository's number-has-a-source rule.
  for (const [name, src] of Object.entries(TIER_SURFACES)) {
    if (name === 'README.md') continue;
    it(`${name} reads the window length from the API instead of hardcoding it`, () => {
      const offending = src
        .split('\n')
        .filter((line) => HARDCODED_WINDOW.test(line) && TIER_WINDOW_CONTEXT.test(line));
      expect(
        offending,
        `${name} writes the tier window length in the source; read validity_secs instead`
      ).toEqual([]);
    });
  }
});

// ── The three states a customer can land on ────────────────────────────────────────────

const VALIDITY_SECS = 2_592_000;

const ACTIVE = {
  highest_tier: 'PRO',
  status: 'active',
  paid_at: 1_754_000_000,
  expires_at: 1_756_592_000,
  expires_at_iso: '2026-08-30T17:33:20Z',
  expires_in_secs: 864_000,
  lapsed_tier: null,
  validity_secs: VALIDITY_SECS,
};

const LAPSED = {
  highest_tier: null,
  status: 'lapsed',
  paid_at: 1_748_000_000,
  expires_at: 1_750_592_000,
  expires_at_iso: '2026-06-22T11:33:20Z',
  expires_in_secs: 0,
  lapsed_tier: 'BUILDER',
  validity_secs: VALIDITY_SECS,
};

const FREE = {
  highest_tier: null,
  status: 'free',
  paid_at: null,
  expires_at: null,
  expires_at_iso: null,
  expires_in_secs: null,
  lapsed_tier: null,
  validity_secs: VALIDITY_SECS,
};

const UNAVAILABLE = {
  highest_tier: null,
  status: 'unavailable',
  paid_at: null,
  expires_at: null,
  expires_at_iso: null,
  expires_in_secs: null,
  lapsed_tier: null,
  validity_secs: VALIDITY_SECS,
  error: 'paid status is temporarily unavailable',
};

const render = (status) => renderToStaticMarkup(<TierStatusNotice status={status} />);

describe('TierStatusNotice renders the status values distinguishably', () => {
  it('renders four different screens for active, lapsed, free and unavailable', () => {
    const screens = [render(ACTIVE), render(LAPSED), render(FREE), render(UNAVAILABLE)];
    expect(new Set(screens).size).toBe(4);
    // Each also carries its state as a data attribute, so a caller can assert on it
    // without matching prose.
    expect(screens[0]).toContain('data-tier-state="active"');
    expect(screens[1]).toContain('data-tier-state="lapsed"');
    expect(screens[2]).toContain('data-tier-state="free"');
    expect(screens[3]).toContain('data-tier-state="unavailable"');
  });

  it('active names the tier, the instant it ends and how long is left', () => {
    const html = render(ACTIVE);
    expect(html).toContain('PRO');
    expect(html).toContain('2026-08-30 17:33 UTC');
    expect(html).toContain('10 days left');
    expect(html).toContain('30 days');
  });

  it('lapsed names WHICH tier lapsed and WHEN', () => {
    const html = render(LAPSED);
    expect(html).toContain('BUILDER');
    expect(html).toMatch(/has lapsed/i);
    expect(html).toContain('2026-06-22 11:33 UTC');
  });

  it('lapsed says what a lapse does not take away, per the shipped backend', () => {
    const html = render(LAPSED);
    // The deploy token is minted from the any-age read, so a paid credit survives a lapse.
    expect(html).toMatch(/deployment credit you already paid for is not revoked/i);
    // Covenants are on chain and claimable from the owner's own wallet regardless.
    expect(html).toMatch(/stays on chain and stays claimable/i);
  });

  it('free names the plan plainly, without a negative headline', () => {
    const html = render(FREE);
    expect(html).toContain('data-tier-state="free"');
    expect(html).toContain('Free');
    expect(html).toContain('Building, deploying and claiming are free.');
    expect(html).toContain('One payment, 30 days. Nothing renews.');
    expect(html).not.toContain('No tier payment');
    expect(html).not.toMatch(/this wallet is on free/i);
  });

  it('unavailable is never rendered as free and never as expired', () => {
    const html = render(UNAVAILABLE);
    // The backend explicitly could not answer, so the screen must carry no verdict.
    expect(html).not.toMatch(/\bfree\b/i);
    expect(html).not.toMatch(/laps(e|ed|es)\b/i);
    expect(html).not.toMatch(/expir(e|ed|es|y)\b/i);
    // It must say a read failed, and pass through the reason the backend gave.
    expect(html).toMatch(/could not be read/i);
    expect(html).toContain('paid status is temporarily unavailable');
  });

  it('renders nothing until a surface has actually asked', () => {
    expect(render(null)).toBe('');
  });

  it('grades a body with no status as unavailable, never as free', () => {
    // An older backend, a truncated proxy response, or a client-side substitute. None of
    // those is an answer, and none may be shown as one.
    const html = render({ highest_tier: null });
    expect(html).toContain('data-tier-state="unavailable"');
    expect(readTierStatus({ highest_tier: null }).state).toBe('unavailable');
  });
});

describe('the window length follows validity_secs and is not written into the frontend', () => {
  it('renders whatever the backend serves, not a fixed 30 days', () => {
    expect(formatValiditySpan(2_592_000)).toBe('30 days');
    expect(formatValiditySpan(1_209_600)).toBe('14 days');
    expect(formatValiditySpan(86_400)).toBe('1 day');
    // Missing or nonsense figures produce no figure at all rather than a guess.
    expect(formatValiditySpan(null)).toBeNull();
    expect(formatValiditySpan(0)).toBeNull();
  });

  it('a changed validity_secs changes what the notice says', () => {
    const fortnight = render({ ...ACTIVE, validity_secs: 1_209_600 });
    expect(fortnight).toContain('14 days');
    expect(fortnight).not.toContain('30 days');
  });

  it('TierTransparency states the period on both surfaces that render it', () => {
    const html = renderToStaticMarkup(<TierTransparency validitySecs={VALIDITY_SECS} />);
    expect(html).toMatch(/Placement period/i);
    expect(html).toContain('30 days');
    expect(html).toMatch(/then lapses/i);
    expect(html).toMatch(/earlier deployment credits stay valid/i);
  });

  it('TierTransparency states no period it cannot source', () => {
    const html = renderToStaticMarkup(<TierTransparency />);
    expect(html).toMatch(/stated validity period/i);
    expect(html).not.toContain('30 days');
  });
});

describe('entitlement still fails closed on every non-active answer', () => {
  it('grants a tier only while it is in force', () => {
    expect(entitledTier(ACTIVE)).toBe('PRO');
    expect(entitledTier(LAPSED)).toBe('FREE');
    expect(entitledTier(FREE)).toBe('FREE');
    expect(entitledTier(UNAVAILABLE)).toBe('FREE');
    expect(entitledTier(null)).toBe('FREE');
    // A body claiming a tier without an active status grants nothing.
    expect(entitledTier({ highest_tier: 'MAX' })).toBe('FREE');
  });
});

describe('no em dash or en dash reaches any of these screens', () => {
  it('renders clean for every state', () => {
    const EM_DASH = String.fromCharCode(0x2014);
    const EN_DASH = String.fromCharCode(0x2013);
    for (const status of [ACTIVE, LAPSED, FREE, UNAVAILABLE]) {
      const html = render(status);
      expect(html.includes(EM_DASH)).toBe(false);
      expect(html.includes(EN_DASH)).toBe(false);
    }
  });
});
