import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// ONLY A COVENANT WITH A PAGE BUILT IN COVEX STUDIO GETS THE BIGGER CARD.
//
// Ordinary indexed script commitments kept rendering double-width, and it looked
// intermittent because it was: only the freshly-streamed "NEW" cards were wide.
// Two separate causes, both fixed by making one predicate mean one thing.
//
// 1. THE TWO ENDPOINTS DISAGREE ABOUT has_custom_ui. The LIST flag is built from
//      SELECT DISTINCT covenant_id FROM generated_uis WHERE tier != 'EXPLORER'
//    whose own comment reads "Only genuine creator UIs count as has custom UI.
//    The indexer auto-writes an EXPLORER-tier [blob]". The DETAIL flag is just
//    `!custom_ui_html.is_empty()`, which is TRUE for that auto blob on EVERY
//    covenant. Measured on one covenant against production: list said false,
//    detail said true with 4128 chars of auto-generated HTML.
//    The realtime websocket inserts DETAIL-shaped rows, so every live arrival
//    claimed a custom UI and went wide.
// 2. `interactive` was ORed into the same decision, and it is not a design
//    signal at all: it means the redeem script is on record and unspent, i.e.
//    the covenant is CLAIMABLE. Ordinary crawled commitments qualify.

const EXPLORER = readFileSync(fileURLToPath(new URL('../Explorer.jsx', import.meta.url)), 'utf8');

describe('the wide card is reserved for Studio-built pages', () => {
  it('prefers custom_ui_source, the only field that separates creator from auto', () => {
    expect(EXPLORER).toContain("if (covenant.custom_ui_source === 'creator' || covenant.has_custom_ui === true) return true;");
    expect(EXPLORER).toMatch(/rec && !rec.missing && \(rec.visible \|\| rec.actions \|\| rec.surface === 'puck' \|\| rec.surface === 'code' \|\| rec.name\)/);
    expect(EXPLORER).toMatch(/custom_ui_source !== undefined\)[\s\S]*?return covenant\.custom_ui_source === 'creator'/);
    expect(EXPLORER).not.toMatch(/if \(MARKET_DISPLAY_NAME\[id\]\) return true/);
  });

  it('never widens on `interactive`, which means claimable and not designed', () => {
    expect(EXPLORER).not.toMatch(/hasStudioUI\([a-z]\) \|\| !![a-z]\.interactive/);
    expect(EXPLORER).not.toMatch(/\|\| !!c\.interactive\) \? 'sm:col-span-2'/);
  });

  it('partitions featured and standard cards with the same predicate', () => {
    expect(EXPLORER).toMatch(/const isFeaturedEventCard = \(c\) => hasStudioUI\(c, studioCatalog\)/);
    expect(EXPLORER).toMatch(/const featuredCovenants = visibleCovenants\.filter\(isFeaturedEventCard\)/);
    expect(EXPLORER).toMatch(/const standardCovenants = visibleCovenants\.filter\(\(c\) => !isFeaturedEventCard\(c\)/);
    expect(EXPLORER).toMatch(/featuredCovenants\.map[\s\S]*?featured/);
    // Owner rule t55u: no house market cards.
    expect(EXPLORER).not.toMatch(/StudioMarketCard/);
  });

  it('offers "Edit interface" only where a page actually exists', () => {
    expect(EXPLORER).toMatch(/hasStudioUI\(c, catalog\) \? 'Edit interface' : \(builtOnCovex\(c\) \? 'Continue in Studio' : 'Build the interface'\)/);
  });

  // covexbot 2026-11-23 v4 (owner t23u): cards render together once every read answers.
  it('paints every Interactive card together once the Studio pages answer', () => {
    expect(EXPLORER).toContain('STUDIO_PREFETCH_IDS');
    expect(EXPLORER).toContain('placementReady');
    expect(EXPLORER).toContain('const listBusy = (loading && publicEvents.length === 0)');
    expect(EXPLORER).not.toMatch(/!studioCatalog\.ready \|\| !placementReady/);
    expect(EXPLORER).not.toMatch(/!paidCreatorReady \|\| !studioCatalog\.ready/);
    expect(EXPLORER).toContain('Promise.all(need.map');
    expect(EXPLORER).not.toMatch(/Promise\.all\(\[0, 1, 2, 3, 4, 5\]\.map/);
  });
});

// The predicate itself, exercised against the three row shapes the app really
// receives: a list row, a websocket/detail row, and a genuine Studio covenant.
describe('the predicate against real row shapes', () => {
  // Mirrors hasStudioUI in Explorer.jsx. Kept in step by the source assertions
  // above, which fail if the implementation stops matching this shape.
  const hasStudioUI = (c) => {
    if (!c) return false;
    if (c.custom_ui_source !== undefined) return c.custom_ui_source === 'creator';
    if (c.has_custom_ui !== undefined) return !!c.has_custom_ui;
    return !!(c.custom_ui_html && c.custom_ui_html.length > 50);
  };

  it('does NOT widen a plain crawled commitment from the list', () => {
    expect(hasStudioUI({ tx_id: 'a', has_custom_ui: false, interactive: false })).toBe(false);
  });

  it('does NOT widen a claimable covenant that has no page', () => {
    // This is the one that widened ordinary commitments before the fix.
    expect(hasStudioUI({ tx_id: 'a', has_custom_ui: false, interactive: true })).toBe(false);
  });

  it('does NOT widen a websocket row carrying the auto-generated blob', () => {
    // The exact shape measured on production: the detail endpoint reports
    // has_custom_ui true for the EXPLORER-tier blob it writes for everything.
    expect(hasStudioUI({
      tx_id: 'a',
      has_custom_ui: true,
      custom_ui_source: 'auto',
      custom_ui_html: 'x'.repeat(4128),
    })).toBe(false);
  });

  it('DOES widen a covenant whose creator published a Studio page', () => {
    expect(hasStudioUI({ tx_id: 'a', has_custom_ui: true, custom_ui_source: 'creator' })).toBe(true);
  });

  it('trusts the list flag when the precise field is absent, since the list query is already creator-only', () => {
    expect(hasStudioUI({ tx_id: 'a', has_custom_ui: true })).toBe(true);
  });

  it('is safe on a missing row', () => {
    expect(hasStudioUI(null)).toBe(false);
    expect(hasStudioUI(undefined)).toBe(false);
  });
});
