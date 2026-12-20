import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { fundingStateWithLive, FUNDED, EMPTY, UNVERIFIED } from '../../lib/covenantFunding.js';

// THE EXPLORER LIST HAS TWO REQUIREMENTS THAT PULLED AGAINST EACH OTHER, and two
// earlier attempts each satisfied one and broke the other:
//
//   1. The page must not SHRINK. Live balances arrive one address at a time from a
//      rate-limited public node, so splitting the list on them alone meant every
// reload resolved a different subset before paint: a page of 60 rendered as 4,
//      and the number changed every refresh.
//   2. Spent covenants must not sit at the TOP. Splitting on the server state alone
//      kept the page full but pinned drained covenants above funded ones in a view
//      labelled "All funded", each showing 0 KAS next to a SPENT badge.
//
// Both hold now because the fetch over-fetches: spent covenants are removed AND the
// gap is backfilled from the spare pool behind the page.

const EXPLORER = readFileSync(fileURLToPath(new URL('../Explorer.jsx', import.meta.url)), 'utf8');

describe('spent covenants do not lead the funded list', () => {
  it('splits on the live reading, so a drained covenant leaves the active list', () => {
    expect(EXPLORER).toMatch(/const spentByEither = \(c\) => \{[\s\S]*?fundingStateWithLive\(c, liveBalances\[c\.address\]\) === EMPTY/);
    // Event rows follow their publication section. Every other covenant still
    // leaves the active list when spentByEither says it is empty.
    expect(EXPLORER).toMatch(/const liveActive = survivingCovenants\.filter\(\(c\) => \{[\s\S]*?return !spentByEither\(c\);\s*\}\);/);
    expect(EXPLORER).toContain("if (item.kind === 'creator_event') return item.spent !== true");
    expect(EXPLORER).toContain("if (section) return false;");
    expect(EXPLORER).not.toContain('...extraSpentCovenants');
  });

  it('does NOT decide membership from the server state alone', () => {
    // That is what put spent covenants at the top of a funded view.
    expect(EXPLORER).not.toMatch(/const spentByServer/);
  });
});

describe('the page stays full while spent covenants leave it', () => {
  it('over-fetches so there is a spare pool to backfill from', () => {
    expect(EXPLORER).toMatch(/const FETCH_MARGIN = \d+/);
    expect(EXPLORER).toMatch(/const FETCH_LIMIT = PAGE_SIZE \+ FETCH_MARGIN/);
    expect(EXPLORER).toMatch(/limit: FETCH_LIMIT/);
  });

  it('shows EVERY fetched covenant instead of holding rows back behind a button', () => {
    // The old whole-page slice hid about 37 already-loaded covenants (roughly 97 of
    // 100 fetched survive the artifact and Toccata filters). A list that withholds
    // rows it already has is the glitch, not the remedy, so the cap is gone.
    expect(EXPLORER).toMatch(/const activeCovenants = liveActive;/);
    expect(EXPLORER).not.toMatch(/liveActive\.slice\(/);
    expect(EXPLORER).not.toMatch(/pagesShown/);
  });

  it('advances paging by the RAW rows fetched, so nothing is skipped or repeated', () => {
    expect(EXPLORER).toMatch(/const nextOffset = offset \+ FETCH_LIMIT/);
  });

  it('has one job for Load more now: fetch the next batch and append it', () => {
    // With nothing held back there is no reveal step, so the button gates on whether
    // the SERVER has more, and cannot linger over an empty client-side pool.
    expect(EXPLORER).toMatch(/if \(!hasMore \|\| loadingMore\) return;/);
    // The gate was `{hasMore && (` alone, which was necessary but not sufficient:
    // "Verified only" and "Sort: Oldest" both had hasMore true over a grid where
    // every fetched row was filtered out, so the button offered "Load more (2,211
    // total)" and could not add a card at any offset. `!allRowsFiltered` is the
    // second half of the same rule (never offer a control whose handler cannot
    // succeed), so this assertion is tightened rather than relaxed.
    // no Load more button at all. The scroll sentinel keeps paging while
    // filters leave the grid short, so no control sits over an empty grid.
    expect(EXPLORER).toContain('hasMore={hasMore} loading={loadingMore} onLoad={loadMore} countVisible={countExplorerCards} />');
    expect(EXPLORER).not.toMatch(/\{hasMore && \(/);
    expect(EXPLORER).not.toMatch(/>\s*Load more|`Load more/);
    expect(EXPLORER).not.toMatch(/total\)`/);
  });

  it('still over-fetches, so the filters have slack and a first load clears PAGE_SIZE', () => {
    // 100 requested, roughly 97 survive: comfortably above the 60 a first screen wants,
    // which is the whole reason the margin exists now that nothing is sliced.
    expect(EXPLORER).toMatch(/const FETCH_LIMIT = PAGE_SIZE \+ FETCH_MARGIN/);
  });

  it('requests a full page of 60', () => {
    expect(EXPLORER).toMatch(/const PAGE_SIZE = 60/);
  });
});

describe('a slow or failed node cannot empty the page', () => {
  const row = { funding_state: FUNDED, address: 'kaspa:q1' };

  it('keeps a covenant ACTIVE while its balance is still loading', () => {
    // This is the property that stops the list shrinking as lookups land: only a
    // SUCCESSFUL zero reading removes a covenant, never a pending or failed one.
    expect(fundingStateWithLive(row, undefined)).toBe(FUNDED);
    expect(fundingStateWithLive(row, null)).toBe(FUNDED);
  });

  it('keeps it ACTIVE when the node errors or answers with a non-number', () => {
    expect(fundingStateWithLive(row, { status: 'error' })).toBe(FUNDED);
    expect(fundingStateWithLive(row, { status: 'ok', sompi: null })).toBe(FUNDED);
    expect(fundingStateWithLive(row, { status: 'ok', sompi: 'nonsense' })).toBe(FUNDED);
  });

  it('removes it ONLY on a successful zero reading', () => {
    expect(fundingStateWithLive(row, { status: 'ok', sompi: 0 })).toBe(EMPTY);
  });

  it('keeps a funded live reading in the list', () => {
    expect(fundingStateWithLive(row, { status: 'ok', sompi: 12345 })).toBe(FUNDED);
  });

  it('leaves an unverified row listable, since it is the only list there is', () => {
    expect(fundingStateWithLive({ address: 'kaspa:q3' }, undefined)).toBe(UNVERIFIED);
    expect(fundingStateWithLive({ address: 'kaspa:q3' }, undefined)).not.toBe(EMPTY);
  });
});
