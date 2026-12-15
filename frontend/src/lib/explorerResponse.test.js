import { describe, it, expect } from 'vitest';
import { readCovenantsResponse, readSnapshotStats } from './explorerResponse';

// Honesty gate: a backend DB error arrives as HTTP 200 + {error}. It must NEVER be
// rendered as a fabricated "no covenants yet" empty state.
describe('readCovenantsResponse', () => {
  it('treats a 200 + {error} body as an ERROR, not an empty list', () => {
    const r = readCovenantsResponse({ total: 0, covenants: [], error: 'database is locked' });
    expect(r.error).toBeTruthy();
    expect(r.covenants).toEqual([]);
    expect(r.total).toBe(0);
  });

  it('returns the covenants and total on a healthy response', () => {
    const r = readCovenantsResponse({ total: 2, covenants: [{ tx_id: 'a' }, { tx_id: 'b' }] });
    expect(r.error).toBeNull();
    expect(r.covenants).toHaveLength(2);
    expect(r.total).toBe(2);
  });

  it('treats a genuinely empty network as empty with NO error (so the honest empty state can render)', () => {
    const r = readCovenantsResponse({ total: 0, covenants: [] });
    expect(r.error).toBeNull();
    expect(r.covenants).toEqual([]);
    expect(r.total).toBe(0);
  });

  it('never throws on a malformed body and yields an empty list', () => {
    expect(readCovenantsResponse({}).covenants).toEqual([]);
    expect(readCovenantsResponse(null).covenants).toEqual([]);
    expect(readCovenantsResponse(undefined).covenants).toEqual([]);
    expect(readCovenantsResponse({ covenants: 'nope' }).covenants).toEqual([]);
  });

  it('ignores an empty or whitespace error string (treats it as no error)', () => {
    expect(readCovenantsResponse({ covenants: [], error: '' }).error).toBeNull();
    expect(readCovenantsResponse({ covenants: [], error: '   ' }).error).toBeNull();
  });

  it('derives total from the list length when total is absent or non-numeric', () => {
    expect(readCovenantsResponse({ covenants: [{ tx_id: 'a' }] }).total).toBe(1);
    expect(readCovenantsResponse({ covenants: [{ tx_id: 'a' }], total: 'NaN' }).total).toBe(1);
  });
});

// Gate C: a filter change cannot alter the snapshot. The hero card must read
// ONLY the network-global data.stats aggregate; data.total is the FILTERED row
// count for the caller's query and must never reach it.
describe('readSnapshotStats (the filter-proof hero card selector)', () => {
  it('a filtered response yields byte-identical snapshot stats to an unfiltered one', () => {
    const stats = { total: 15234, paid: 7, tvl_kas: 12600000 };
    const unfiltered = { total: 15234, covenants: [], stats };
    const filtered   = { total: 40,    covenants: [], stats };   // same network, a category applied
    expect(readSnapshotStats(filtered)).toEqual(readSnapshotStats(unfiltered));
    // and the filtered top-level total must not appear anywhere in the output
    expect(Object.values(readSnapshotStats(filtered))).not.toContain(40);
  });

  it('a missing stats block (offset > 0, or a backend that omitted it) preserves the previous values', () => {
    const prev = { total: 15234, paidCount: 7, totalTVL: 12600000 };
    expect(readSnapshotStats({ total: 40, covenants: [] }, prev)).toEqual(prev);
    expect(readSnapshotStats(null, prev)).toEqual(prev);
    expect(readSnapshotStats({ stats: null }, prev)).toEqual(prev);
  });

  it('non-finite stats fields fall back to prev, never to 0', () => {
    const prev = { total: 15234, indexed: 76832, paidCount: 7, totalTVL: 12600000, liveVerifiedKas: null, unverifiedCovenants: null, verifiedFunded: 3311, networkTotal: 91823, networkTotalSource: 'a third-party index' };
    // Every field non-finite: indexed falls back through s.total (NaN) to prev.indexed, not 0.
    expect(readSnapshotStats({ stats: { total: 'NaN', indexed: 'NaN', paid: Infinity, tvl_kas: null, verified_funded: 'NaN' } }, prev)).toEqual(prev);
    // a partially good payload keeps the good fields and preserves the rest
    expect(readSnapshotStats({ stats: { total: 15235, indexed: 76833, paid: 'x', tvl_kas: undefined } }, prev))
      .toEqual({ total: 15235, indexed: 76833, paidCount: 7, totalTVL: 12600000, liveVerifiedKas: null, unverifiedCovenants: null, verifiedFunded: 3311, networkTotal: 91823, networkTotalSource: 'a third-party index' });
  });

  it('indexed falls back to the list total when the backend omits it', () => {
    // An older backend sends no `indexed`; the hero must still show a real number, not 0.
    const r = readSnapshotStats({ covenants: [], stats: { total: 18833, paid: 1, tvl_kas: 2.5 } },
      { total: 0, indexed: 0, paidCount: 0, totalTVL: 0 });
    expect(r.indexed).toBe(18833);
  });

  it('reads only the stats sub-object fields', () => {
    const r = readSnapshotStats({ total: 40, limit: 60, covenants: [{ tx_id: 'a' }], stats: { total: 3, indexed: 99, paid: 1, tvl_kas: 2.5, verified_funded: 2 } });
    expect(r).toEqual({ total: 3, indexed: 99, paidCount: 1, totalTVL: 2.5, liveVerifiedKas: null, unverifiedCovenants: null, verifiedFunded: 2, networkTotal: null, networkTotalSource: null });
  });
});

// Honesty gate: "no stats block in this response" and "stats present" are distinct
// states. Unknown must never be minted as 0, but a true 0 from a real payload is a
// fact and passes through.
describe('readSnapshotStats never fabricates figures (the unknown-is-not-zero contract)', () => {
  it('with NO prior payload, a response without a stats block gives back null, never zeros', () => {
    expect(readSnapshotStats({ total: 40, covenants: [] })).toBeNull();
    expect(readSnapshotStats(null)).toBeNull();
    expect(readSnapshotStats(undefined)).toBeNull();
    expect(readSnapshotStats({ stats: null })).toBeNull();
    expect(readSnapshotStats({ stats: 'nope' })).toBeNull();
  });

  it('a real payload carrying zeros gives back real zeros (a zero is a fact)', () => {
    expect(readSnapshotStats({ covenants: [], stats: { total: 0, indexed: 0, paid: 0, tvl_kas: 0, verified_funded: 0 } }))
      .toEqual({ total: 0, indexed: 0, paidCount: 0, totalTVL: 0, liveVerifiedKas: null, unverifiedCovenants: null, verifiedFunded: 0, networkTotal: null, networkTotalSource: null });
  });

  it('after a real payload, a later response without a stats block keeps the last real values', () => {
    // First poll: the real payload (offset 0 carries the stats block).
    const first = readSnapshotStats({ covenants: [], stats: { total: 15234, indexed: 76832, paid: 7, tvl_kas: 12600000, verified_funded: 3311 } });
    expect(first).toEqual({ total: 15234, indexed: 76832, paidCount: 7, totalTVL: 12600000, liveVerifiedKas: null, unverifiedCovenants: null, verifiedFunded: 3311, networkTotal: null, networkTotalSource: null });
    // Later polls: no stats block (offset > 0, or the backend omitted it). prev came
    // from a real payload, so preserving it is honest.
    const second = readSnapshotStats({ total: 40, covenants: [] }, first);
    expect(second).toEqual(first);
    // And a further one still holds.
    expect(readSnapshotStats({ covenants: [] }, second)).toEqual(first);
  });

  it('with NO prior payload, unknown fields inside a present stats block stay null, never 0', () => {
    const r = readSnapshotStats({ covenants: [], stats: { paid: 3 } });
    expect(r.paidCount).toBe(3);
    expect(r.total).toBeNull();
    expect(r.indexed).toBeNull();
    expect(r.totalTVL).toBeNull();
    // Non-finite garbage with no prior payload is also null, never 0.
    const g = readSnapshotStats({ covenants: [], stats: { total: 'NaN', indexed: Infinity, paid: 'x', tvl_kas: 'oops', verified_funded: 'nope' } });
    expect(g).toEqual({ total: null, indexed: null, paidCount: null, totalTVL: null, liveVerifiedKas: null, unverifiedCovenants: null, verifiedFunded: null, networkTotal: null, networkTotalSource: null });
  });

  it('the verified/active figure reads verified_funded and NEVER fills from any other count', () => {
    // Present: passes through.
    expect(readSnapshotStats({ covenants: [], stats: { total: 9, indexed: 80000, paid: 1, tvl_kas: 1, verified_funded: 3311 } }).verifiedFunded).toBe(3311);
    // Absent: stays null even though total/indexed/networkTotal are all present. The verified
    // figure means "our node checked this holds funds NOW"; minting it from an archival or
    // third-party count would fabricate a verification that never happened.
    const r = readSnapshotStats({ covenants: [], stats: { total: 9, indexed: 80000, paid: 1, tvl_kas: 1, network_covenants: { covenants: 92000, source: 's' } } });
    expect(r.verifiedFunded).toBeNull();
    expect(r.networkTotal).toBe(92000);
  });
});

// Source honesty gate: the "Total Kaspa covenants" figure is the THIRD PARTY's number and
// nothing else. It must never be minted from our own counts (a silent source swap), never
// fabricated as 0, and it carries its source label alongside so the UI can cite it.
describe('readSnapshotStats third-party network total (network_covenants)', () => {
  const block = { covenants: 91823, active_utxos: 6197, source: 'a public third-party covenant index', third_party: true, verified_by_covex: false, seconds_since_success: 12 };

  it('reads the count and source from a present block', () => {
    const r = readSnapshotStats({ covenants: [], stats: { total: 3, indexed: 99, paid: 1, tvl_kas: 2.5, network_covenants: block } });
    expect(r.networkTotal).toBe(91823);
    expect(r.networkTotalSource).toBe('a public third-party covenant index');
  });

  it('a null block (cross-check off or no fresh snapshot) stays null and NEVER falls back to our own counts', () => {
    const r = readSnapshotStats({ covenants: [], stats: { total: 15234, indexed: 76832, paid: 7, tvl_kas: 1, network_covenants: null } });
    expect(r.networkTotal).toBeNull();
    // The whole point: 76832 (ours) must not surface as the network-wide total.
    expect(r.networkTotal).not.toBe(76832);
  });

  it('a later payload without the block preserves the last real third-party reading', () => {
    const first = readSnapshotStats({ covenants: [], stats: { total: 3, paid: 1, tvl_kas: 2.5, network_covenants: block } });
    const second = readSnapshotStats({ covenants: [], stats: { total: 4, paid: 1, tvl_kas: 2.5 } }, first);
    expect(second.networkTotal).toBe(91823);
    expect(second.networkTotalSource).toBe('a public third-party covenant index');
  });

  it('a garbage count falls back to prev (or null), never to 0 and never to our numbers', () => {
    const prevd = readSnapshotStats({ covenants: [], stats: { total: 3, paid: 1, tvl_kas: 2.5, network_covenants: block } });
    const bad = { ...block, covenants: 'NaN' };
    expect(readSnapshotStats({ covenants: [], stats: { total: 3, paid: 1, tvl_kas: 2.5, network_covenants: bad } }, prevd).networkTotal).toBe(91823);
    expect(readSnapshotStats({ covenants: [], stats: { total: 3, paid: 1, tvl_kas: 2.5, network_covenants: bad } }).networkTotal).toBeNull();
  });

  it('a true zero from a real third-party block passes through (a zero is a fact, and compare() upstream already refuses zero references)', () => {
    const r = readSnapshotStats({ covenants: [], stats: { total: 3, paid: 1, tvl_kas: 2.5, network_covenants: { ...block, covenants: 0 } } });
    expect(r.networkTotal).toBe(0);
  });
});
