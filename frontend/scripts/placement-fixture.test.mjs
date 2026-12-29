import assert from 'node:assert/strict';
import { test } from 'vitest';
import { placementFixture } from './placement-fixture.mjs';
import { eligiblePaidStatus } from '../src/lib/paidStatus.js';
import { readPlacementStatus, placementFromPaidStatus } from '../src/lib/eventOrder.js';

const address = 'kaspa:fixture-2';
const url = new URL('/api/paid-status?network=mainnet&address='+address, 'https://example.invalid');
const response = body => new Response(JSON.stringify(body));

test('the discovery fixture binds the tier and duration to the queried mainnet creator', async () => {
  for (const tier of ['MAX','PRO','BUILDER',null]) {
    const raw = placementFixture(url,tier);
    assert.equal(raw.address,address);
    assert.equal(eligiblePaidStatus(raw,address),true);
    if (tier) assert.equal(raw.expires_at - raw.paid_at,raw.validity_secs);
    const paid = await readPlacementStatus(response(raw),address);
    assert.equal(placementFromPaidStatus(paid,undefined,address)?.creator_tier ?? null,tier);
  }
});

test('missing identity, expired, wrong account and stale records cannot create a sponsored listing',async () => {
  const valid = placementFixture(url,'PRO');
  for (const body of [
    { status:'active', highest_tier:'PRO', expires_at:valid.expires_at },
    placementFixture(url,'PRO',Math.floor(Date.now()/1000)-7200),
    { ...valid,address:'kaspa:fixture-3' },
    { ...valid,network:'other' },
    { ...valid,stale:true },
    { ...valid,expires_in_secs:0 },
    { ...valid,expires_at_iso:new Date(0).toISOString() },
  ]) {
    assert.equal(eligiblePaidStatus(body,address),false);
    const status = await readPlacementStatus(response(body),address);
    assert.equal(placementFromPaidStatus(status,undefined,address),null);
  }
});
