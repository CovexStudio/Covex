import { describe, it, expect } from 'vitest';
import {
  buildCovenantListParams,
  CATEGORY_QUERY,
  SERVER_CATEGORIES,
  ARTIFACT_CATEGORIES,
  isArtifactRow,
} from '../explorerQuery.js';

const base = { network: 'mainnet', limit: 60, offset: 0 };
const params = (extra) => new URLSearchParams(buildCovenantListParams({ ...base, ...extra }));

// The list URL is a compatibility contract: absent sort/state must reproduce the
// pre-feature request byte for byte, and the new categories must use the exact
// server-side category= filter (never a fuzzy q= search).
describe('buildCovenantListParams', () => {
  it('emits only network/limit/offset by default (defaults preserve the old URL)', () => {
    expect(buildCovenantListParams(base)).toBe('network=mainnet&limit=60&offset=0');
  });

  it('sends class only for the indexed and interactive partitions', () => {
    expect(params({ covenantClass: 'all' }).has('class')).toBe(false);
    expect(params({ covenantClass: 'indexed' }).get('class')).toBe('indexed');
    expect(params({ covenantClass: 'interactive' }).get('class')).toBe('interactive');
  });

  it('keeps the include_raw "Show all" flag', () => {
    expect(params({ includeRaw: true }).get('include_raw')).toBe('1');
    expect(params({ includeRaw: false }).has('include_raw')).toBe(false);
  });

  it('maps a covenant-type filter to its q term, never a category param', () => {
    const p = params({ category: 'Timelock & Vesting' });
    expect(p.get('q')).toBe(CATEGORY_QUERY['Timelock & Vesting']);
    expect(p.has('category')).toBe(false);
  });

  it('every covenant-type q term searches machine id stems the backend can write', () => {
    // Each term must be a lowercase covenant_type id fragment (deploy-record kind
    // stems or structural ids), so a chip is a genuine covenant-type search. A
    // marketing word here would quietly recreate the old fiction filters.
    const ID_STEM = /^[a-z0-9_-]+$/;
    for (const terms of Object.values(CATEGORY_QUERY)) {
      for (const t of terms.split('|')) expect(t).toMatch(ID_STEM);
    }
  });

  it('maps each enriched category to the EXACT server-side category param', () => {
    for (const cat of SERVER_CATEGORIES) {
      const p = params({ category: cat });
      expect(p.get('category')).toBe(cat);
      expect(p.has('q')).toBe(false);
    }
  });

  it('serves exactly the stored category vocabulary server-side', () => {
    // Byte-for-byte the value the backend writes for the opaque bulk. The four
    // inscription protocols left the filter with the 2026-08-13 second ruling:
    // token/name artifacts are not covenants and do not render here at all.
    expect(SERVER_CATEGORIES).toEqual(['P2SH Commitments']);
  });

  it('classifies artifact rows for exclusion, byte-for-byte against the stored categories', () => {
    expect(ARTIFACT_CATEGORIES).toEqual(['KRC-20', 'KRC-721', 'KNS', 'Inscriptions']);
    for (const cat of ARTIFACT_CATEGORIES) {
      expect(isArtifactRow({ category: cat })).toBe(true);
    }
    expect(isArtifactRow({ category: 'P2SH Commitments' })).toBe(false);
    expect(isArtifactRow({})).toBe(false);
    expect(isArtifactRow(null)).toBe(false);
  });

  it('sends no filter for All or an unknown category', () => {
    for (const cat of ['All', 'Not A Real Category', undefined]) {
      const p = params({ category: cat });
      expect(p.has('q')).toBe(false);
      expect(p.has('category')).toBe(false);
    }
  });

  it('always leaves public placement to the server', () => {
    expect(params({ sort: 'tvl' }).has('sort')).toBe(false);
    expect(params({ sort: 'oldest' }).has('sort')).toBe(false);
    expect(params({ sort: 'newest' }).has('sort')).toBe(false);
    expect(params({ sort: 'tier' }).has('sort')).toBe(false);
    expect(params({}).has('sort')).toBe(false);
  });

  it('drops an unknown sort value entirely (server default wins, nothing leaks)', () => {
    expect(params({ sort: 'amount; DROP TABLE' }).has('sort')).toBe(false);
  });

  it('appends every explicit liveness state and omits the active default', () => {
    expect(params({ state: 'spent' }).get('state')).toBe('spent');
    expect(params({ state: 'all' }).get('state')).toBe('all');
    expect(params({ state: 'funded' }).get('state')).toBe('funded');
    expect(params({ state: 'unverified' }).get('state')).toBe('unverified');
    expect(params({ state: 'active' }).has('state')).toBe(false);
    expect(params({ state: 'bogus' }).has('state')).toBe(false);
    expect(params({}).has('state')).toBe(false);
  });

  it('discards all historical sort settings without losing real filters', () => {
    for (const sort of ['name','recent','tvl','oldest','tier']) {
      const current = {state:'funded',includeRaw:true,category:'P2SH Commitments'};
      expect(params({...current,sort}).toString()).toBe(params(current).toString());
    }
  });
});
