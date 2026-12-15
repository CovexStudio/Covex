import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { isArtifactRow, isPostToccataCovenant } from '../../lib/explorerQuery.js';
import { covenantIdCandidates, normalizeSearchTerm } from '../../lib/covenantId.js';

// THE LIST HEADER AND THE GRID HAVE TO BE THE SAME CLAIM.
//
// Two of the three explorer views rendered an empty grid under a header announcing
// thousands of matches, above an enabled "Load more (N total)" button that could
// never add a card:
//
//   "Verified only" -> 0 cards, header "2,211 funded on-chain", Load more (2,211)
//   "Sort: Oldest"  -> 0 cards, header "3,273 funded on-chain", Load more (3,269)
//
// The cause is a split brain, not a bad number. `listTotal` is the SERVER's count for
// the query; the grid renders `survivingCovenants`, which is that payload after three
// filters the server knows nothing about (inscription artifacts, opaque P2SH, and the
// Toccata DAA floor). On the curated set 93 of 100 rows carry block_daa_score = 0, and
// on sort=oldest 100 of 100 do, at every offset measured (0, 100, 200, 300). So the
// count and the grid could not agree, and paging could not fix it.

const EXPLORER = readFileSync(fileURLToPath(new URL('../Explorer.jsx', import.meta.url)), 'utf8');

describe('the client-side filters really are what empties those views', () => {
  // The predicates are pure and exported, so this half is a behaviour test rather
  // than a source assertion: it reproduces the measured payload shapes.
  it('deletes an archival row with no DAA score of its own', () => {
    expect(isPostToccataCovenant({ network: 'mainnet', block_daa_score: 0 })).toBe(false);
    expect(isPostToccataCovenant({ network: 'mainnet', block_daa_score: null })).toBe(false);
    expect(isPostToccataCovenant({ network: 'mainnet' })).toBe(false);
  });

  it('keeps a genuine post-fork covenant', () => {
    expect(isPostToccataCovenant({ network: 'mainnet', block_daa_score: 474_165_565 })).toBe(true);
    expect(isPostToccataCovenant({ network: 'mainnet', block_daa_score: 999_999_999 })).toBe(true);
  });

  it('does not treat a classified Studio covenant as an opaque P2SH bucket row', () => {
    expect(EXPLORER).toContain("if (ct.startsWith('p2sh-') && ct !== 'p2sh-commitment') return false;");
  });

  it('a whole page of the measured sort=oldest payload survives at zero', () => {
    const page = Array.from({ length: 100 }, (_, i) => ({
      tx_id: `row${i}`, network: 'mainnet', block_daa_score: 0, category: 'P2SH Commitments',
    }));
    const surviving = page.filter((c) => !isArtifactRow(c) && isPostToccataCovenant(c));
    expect(surviving).toHaveLength(0);
  });
});

describe('the header never claims a count the grid cannot show', () => {
  it('computes an explicit "everything was filtered out" state', () => {
    expect(EXPLORER).toMatch(/const allRowsFiltered = covenants\.length > 0 && survivingCovenants\.length === 0;/);
  });

  it('swaps the count line for an honest sentence in that state', () => {
    expect(EXPLORER).toContain('every one of them is filtered out here');
  });

  it('never prints the bare server total while the grid is empty', () => {
    // The old line was unconditional. If the ternary is ever removed, the header
    // goes back to asserting 2,211 covenants above zero cards.
    const countLine = /\{listTotal\.toLocaleString\(\)\} \{showSpentHistory \? 'indexed as spent' : 'funded on-chain'\}/;
    expect(EXPLORER).not.toMatch(countLine);
  });

  it('shows no Load more control and no server total (owner t60u)', () => {
    // An enabled control whose handler cannot succeed was the defect. There is no
    // control now: the sentinel pages on its own and the misleading total is gone.
    expect(EXPLORER).not.toMatch(/Load more \(\$\{listTotal/);
    expect(EXPLORER).toContain('hasMore={hasMore} loading={loadingMore} onLoad={loadMore} countVisible={countExplorerCards}');
    expect(EXPLORER).toContain('<AutoLoadSentinel hasMore={interactiveHasMore}');
  });
});

describe('a filtered zero is not "this chain has no covenants"', () => {
  it('does not treat a kind menu as an empty chain', () => {
    expect(EXPLORER).not.toMatch(/activeCategory/);
    expect(EXPLORER).not.toContain('Filter by kind');
    expect(EXPLORER).toMatch(/const isEmptyMainnet = isMainnet\(kaspaNetwork\) && noRows;/);
  });

  it('keeps Clear filters for rows the explorer cannot show', () => {
    expect(EXPLORER).toMatch(/function FilteredEmptyState\(/);
    expect(EXPLORER).toMatch(/Clear filters/);
    expect(EXPLORER).toContain('Nothing here can be shown as a covenant.');
    const mounts = EXPLORER.match(/<FilteredEmptyState/g) || [];
    expect(mounts.length).toBe(1);
  });

  it('keeps the global "be the first" panel for a genuinely empty non-mainnet view', () => {
    expect(EXPLORER).toMatch(/\{noRows && !isEmptyMainnet && \(/);
  });
});

// R4-G10 (2026-11-23): Explore no longer reads the market catalogue. With no
// catalogue there are no event cards to fail closed, so these pins now assert
// the read is gone and nothing can list a created market.
describe('Explore reads no market catalogue (R4-G10, was: event cards fail closed)', () => {
  it('never fetches the catalogue, so no event set can go stale', () => {
    expect(EXPLORER).not.toContain("apiUrl('/markets')");
    expect(EXPLORER).not.toMatch(/setStudioMarketsStale\(true\)/);
  });

  it('never fills the event set', () => {
    expect(EXPLORER).not.toMatch(/setStudioMarkets\(sortStudioEventMarkets\(rows\)\)/);
  });

  it('never lists a created market', () => {
    expect(EXPLORER).not.toMatch(/data\.markets\.filter/);
  });
});

describe('published event shells share the verified market catalogue gate', () => {
  it('filters Explore rows before featured and standard cards are partitioned', () => {
    expect(EXPLORER).toMatch(/const covenantOnly = listedCovenants\.filter\([\s\S]*?&& catalogueEligible\(c\)\);/);
    expect(EXPLORER).toMatch(/const featuredCovenants = visibleCovenants\.filter/);
    expect(EXPLORER).toMatch(/const standardCovenants = visibleCovenants\.filter/);
  });

  it('applies the same gate to keyword and wallet search while retaining exact-id audit search', () => {
    expect(EXPLORER).toMatch(/searchResults\.type === 'covenant'[\s\S]*?\? searchResults\.data[\s\S]*?: searchResults\.data\.filter/);
    expect(EXPLORER).toMatch(/No public catalogue results match this search\./);
  });

  it('does not cold-fetch terminal config for ordinary catalogue rows', () => {
    expect(EXPLORER).toContain('if (out.length >= STUDIO_CATALOG_CAP) break');
    expect(EXPLORER).toContain('const STUDIO_CATALOG_CAP = 64');
    expect(EXPLORER).not.toMatch(/\.\.\.featured, \.\.\.flagged, \.\.\.rest/);
    expect(EXPLORER).toContain('Promise.all(need.map');
    expect(EXPLORER).not.toMatch(/Promise\.all\(\[0, 1, 2, 3, 4, 5\]\.map/);
  });
});

describe('txid search asks for every id shape the index uses', () => {
  it('no longer rewrites a bare hash into an outpoint before querying', () => {
    // The one line that made a covenant unfindable by its own txid while it was
    // rendered as a card on the same screen.
    expect(EXPLORER).not.toMatch(/return `\$\{q\.toLowerCase\(\)\}:0`/);
    expect(normalizeSearchTerm('c23935a160c343032cf209c7e07ee6e3c5211ed56919e479b34c07d149989c08'))
      .toBe('c23935a160c343032cf209c7e07ee6e3c5211ed56919e479b34c07d149989c08');
  });

  it('treats a bare 64-hex paste as an id, not a keyword', () => {
    expect(EXPLORER).toMatch(/const isTxId = !isWalletAddr && looksLikeCovenantId\(q\);/);
  });

  it('walks the candidate shapes and falls back to the keyword search', () => {
    expect(EXPLORER).toMatch(/const candidates = covenantIdCandidates\(q\);/);
    expect(EXPLORER).toMatch(/if \(i >= candidates\.length\) return runKeywordSearch\(q, \{ idFallback: true \}\);/);
    // Both shapes are genuinely offered for the measured live ids.
    expect(covenantIdCandidates('c23935a160c343032cf209c7e07ee6e3c5211ed56919e479b34c07d149989c08')).toHaveLength(2);
    expect(covenantIdCandidates('19af318729e54aa9da3cdac7998daa99702f8131bf8bd0a793bf608c60672dd5:0')).toHaveLength(2);
  });

  it('does not teach example queries on the search bar', () => {
    expect(EXPLORER).not.toMatch(/fillSearch\(/);
    expect(EXPLORER).not.toContain('<span>Try:</span>');
    expect(EXPLORER).not.toContain('placeholder="raffle, basketball, address, or txid"');
  });
});
