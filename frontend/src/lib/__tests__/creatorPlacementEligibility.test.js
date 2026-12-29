import { describe, expect, it } from 'vitest';
import {
  applyCreatorPlacement, attachCreatorPlacements, chainTvlKas, currentCreatorPlacements, lookupCreatorPlacements,
  placementFromPaidStatus, readPlacementStatus, sortPublicEvents, sortStudioEventMarkets,
} from '../eventOrder.js';

const creator = 'kaspa:publisher';
const other = 'kaspa:someone-else';
const now = Math.floor(Date.now() / 1000);
const active = {
  status: 'active', address: creator, network: 'mainnet', highest_tier: 'MAX',
  paid_at: now - 60, expires_at: now + 240, expires_in_secs: 240, validity_secs: 300,
};
const stamp = { placement_rank: 100, creator_tier: 'MAX', placement_expires_at: active.expires_at };
const rows = [
  { id: 'small', creator_addr: creator, tvl_kas: 2 },
  { id: 'large', creator_addr: other, tvl_kas: 200 },
];
const market = { id: 'market', creator_address: creator, ...stamp };

async function checkSurfaces(body, expected, useWire = false) {
  const read = addr => useWire ? readPlacementStatus(new Response(body), addr) : body;
  const found = await lookupCreatorPlacements([creator], read, now);
  const items = rows.map(row => applyCreatorPlacement(row, found));
  expect(sortPublicEvents(items, chainTvlKas, now).map(row => row.id))
    .toEqual(expected ? ['small', 'large'] : ['large', 'small']);
  expect(found[creator]).toEqual(expected);
  const [entry] = await attachCreatorPlacements([market], read, now);
  expect(entry.placement_rank).toEqual(expected?.placement_rank);
  expect(entry.creator_tier).toEqual(expected?.creator_tier);
  expect(placementFromPaidStatus(await read(creator), now, creator)).toEqual(expected);
}

describe('Explore priority and market list and detail marks follow the named creator', () => {
  it('accepts a matching account with an integer expiry and no optional success flags', async () => {
    await checkSurfaces(active, stamp);
    await checkSurfaces(JSON.stringify(active), stamp, true);
  });
  it.each([
    ['different account', { address: other }],
    ['wrong network', { network: 'testnet' }],
    ['missing account', { address: undefined }],
    ['missing network', { network: undefined }],
    ['failed lookup', { success: false }],
    ['unavailable service', { available: false }],
    ['explicit error', { error: 'status unavailable' }],
    ['stale response', { stale: true }],
    ['string expiry', { expires_at: String(active.expires_at) }],
    ['expired period', { expires_at: now - 1 }],
    ['contradictory status', { tier_status: 'free' }],
    ['lapsed tier alongside live tier', { lapsed_tier: 'PRO' }],
  ])('clears a previously stamped market and denies Explore priority for %s [%#]', async (_label, patch) => {
    const body = { ...active, ...patch };
    await checkSurfaces(body, null);
    await checkSurfaces(JSON.stringify(body), null, true);
  });
  it('rejects duplicate keys, rounded numeric tokens and unbound status at the HTTP boundary', async () => {
    const json = JSON.stringify(active);
    await checkSurfaces('{"address":"kaspa:other",' + json.slice(1), null, true);
    await checkSurfaces(json.replace(active.expires_at, active.expires_at + '.000000000001'), null, true);
    await checkSurfaces(JSON.stringify({
      status: 'active', highest_tier: 'MAX', expires_at: active.expires_at,
    }), null, true);
  });
  it('omits a transient HTTP failure from Explore and grants no market badge from row fields', async () => {
    const read = addr => readPlacementStatus(new Response(JSON.stringify(active), { status: 503 }), addr);
    expect(await lookupCreatorPlacements([creator], read, now)).toEqual({});
    const [entry] = await attachCreatorPlacements([market], read, now);
    expect(entry.placement_rank).toBeUndefined();
    expect(entry.creator_tier).toBeUndefined();
  });
});

describe('placement expiry while an already rendered view remains open', () => {
  it('keeps the paid-status identity when a successful response reaches the wrong row', async () => {
    const checked = await readPlacementStatus(new Response(JSON.stringify(active)), creator);
    expect(placementFromPaidStatus(checked, now, other)).toBeNull();
    const [row] = await attachCreatorPlacements([{ ...market, creator_address: other }], async () => checked, now);
    expect(row.creator_tier).toBeUndefined();
    expect((await lookupCreatorPlacements([other], async () => checked, now))[other]).toBeNull();
  });
  it('clears Explore and market marks and reorders by actual locked value after expiry', () => {
    const end = active.expires_at;
    const checked = { [creator]: stamp };
    const catalogue = [
      { ...market, participants: { yes: [{ stake_sompi: 2_000_000_007 }] } },
      { id: 'large', creator_address: other, participants: { yes: [{ stake_sompi: 20_000_000_009 }] } },
    ];
    expect(sortStudioEventMarkets(catalogue, end).map(r => r.id)).toEqual(['market', 'large']);
    const after = sortStudioEventMarkets(catalogue, end + 1);
    expect(after.map(r => r.id)).toEqual(['large', 'market']);
    expect(after[1].creator_tier).toBeUndefined();
    expect(currentCreatorPlacements(checked, end)).toEqual(checked);
    const expired = currentCreatorPlacements(checked, end + 1);
    expect(expired[creator]).toBeNull();
    expect(applyCreatorPlacement(market, expired).creator_tier).toBeUndefined();
    expect(catalogue[0].creator_tier).toBe('MAX');
  });
});
