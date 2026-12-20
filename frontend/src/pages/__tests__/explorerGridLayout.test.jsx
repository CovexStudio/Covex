import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// THE RAGGED-GRID BUG. Covenants sometimes rendered as a broken, uneven wall of
// cards: a wide card alone on its own row, then a wide plus a narrow one, then
// three narrow ones. Reproduced in a browser at 1400px.
//
// Cause: a featured covenant (custom UI or interactive) gets `sm:col-span-2`.
// Tailwind breakpoints are MIN-WIDTH, so that span does not stop at the
// 2-column `sm` layout - it survives into the 3-column `lg` layout, where it
// becomes a 2-of-3 card. CSS grid's default `row` auto-flow never goes BACK to
// fill the single leftover column, so every featured card stranded a hole beside
// it and the rows stopped lining up. Measured before the fix: rows of 1, 1, 1, 2
// and 3 cards with two different widths. After adding dense packing: every row
// packs to about 98% of the track.
//
// This is why the fix is a grid property and not a per-card tweak: the raggedness
// is a property of how the whole track is filled, and it only ever appears when a
// featured covenant is on the page, which is exactly why it looked intermittent.

const EXPLORER = readFileSync(
  fileURLToPath(new URL('../Explorer.jsx', import.meta.url)),
  'utf8',
);

describe('the covenant list is funded websites', () => {
  it('does not offer an Indexed category tab', () => {
    expect(EXPLORER).not.toContain('aria-label="Covenant category"');
    expect(EXPLORER).not.toContain("['indexed', 'Indexed'");
    expect(EXPLORER).not.toContain('exactCount(interactiveShown)');
  });

  it('gives published websites a one-up grid on phones and three-up from md', () => {
    expect(EXPLORER).toContain('grid grid-cols-1 items-stretch gap-4 md:grid-cols-3');
    expect(EXPLORER).toContain('publicEvents.map');
    expect(EXPLORER).toContain('!c?.interactive || isClosedPlayEvent(c)');
    expect(EXPLORER).toContain('uniform');
  });

  it('lists every interactive website and only uses paid tiers to sort', () => {
    expect(EXPLORER).toContain('Published Studio sites with a preview lead');
    expect(EXPLORER).toContain('applyCreatorPlacement(row, placementByAddress)');
    expect(EXPLORER).toContain('sortPublicEvents(');
    expect(EXPLORER).not.toContain('Published sites');
    expect(EXPLORER).not.toContain('Default pages');
    expect(EXPLORER).not.toContain('Studio pages with a preview');
    expect(EXPLORER).not.toContain('Funded locks that still use the default page');
    expect(EXPLORER).not.toMatch(/if \(rec.absent \|\| !rec.visible \|\| !rec.actions\) return 'record'/);
    expect(EXPLORER).toContain('featured={!!item.designed}');
  });

  it('does not render an indexed-only grid on Explore', () => {
    expect(EXPLORER).not.toMatch(/items=\{\[\.\.\.indexedFeatured, \.\.\.indexedStandard\]\}/);
    expect(EXPLORER).not.toContain('No indexed covenants are holding funds in this view.');
  });

  it('keeps the span and the featured flag on the SAME predicate', () => {
    // If the width and the styling ever disagreed, a card would be visually
    // promoted without the space to hold it, or vice versa. The predicate is
    // now the Studio-page test alone: `interactive` means claimable, not
    // designed, and ORing it widened ordinary crawled commitments.
    expect(EXPLORER).toMatch(/const isFeaturedEventCard = \(c\) => hasStudioUI\(c, studioCatalog\)/);
    expect(EXPLORER).toMatch(/const featuredCovenants = visibleCovenants\.filter\(isFeaturedEventCard\)/);
    expect(EXPLORER).toMatch(/const standardCovenants = visibleCovenants\.filter\(\(c\) => !isFeaturedEventCard\(c\)/);
    expect(EXPLORER).not.toMatch(/\|\| !!c\.interactive\) \? 'sm:col-span-2'/);
  });

  it('drops generic titles, Closed participation, and unpaid creator dumps', () => {
    expect(EXPLORER).toContain('uniqueExploreRows');
    expect(EXPLORER).toContain('if (isGenericExploreTitle(name)) return false');
    expect(EXPLORER).not.toContain('isGenericExploreTitle(name) && !isPublishedExploreSite');
    expect(EXPLORER).not.toContain('!item.designed && isGenericExploreTitle');
    expect(EXPLORER).toContain("row?.has_custom_ui === true || row?.custom_ui_source === 'creator'");
    expect(EXPLORER).toContain('PARTICIPATION_CLOSED.has(name)');
    expect(EXPLORER).toContain('coverTitleFromConfig');
    expect(EXPLORER).toContain('CoverStage');
  });

  it('paints standing websites immediately and keeps published hopped locks on Open', () => {
    // 2026-11-23 v4: the grid waits for every card read, then shows them together.
    expect(EXPLORER).toContain('const listBusy = (loading && publicEvents.length === 0)');
    expect(EXPLORER).toContain('CARDS_READY_CAP_MS');
    expect(EXPLORER).toContain('isPublishedExploreSite');
    // Owner rule t55u: no house placeholders or pending house sites.
    expect(EXPLORER).not.toContain('namedSitesPending');
    expect(EXPLORER).not.toContain('namedPlaceholderRows');
    expect(EXPLORER).toContain('const allRowsFiltered = covenants.length > 0 && survivingCovenants.length === 0;');
    expect(EXPLORER).toContain('allRowsFiltered && publicEvents.length === 0');
    expect(EXPLORER).toContain('hopAwareFunding');
    expect(EXPLORER).not.toContain('listBusy = loading || !studioCatalog.ready');
    expect(EXPLORER).toContain('STUDIO_PREFETCH_IDS.every');
    expect(EXPLORER).not.toContain('useNamedStudioCovenants');
    expect(EXPLORER).not.toContain('cvx.namedStudio.v1');
  });
});
