import { beforeEach, describe, expect, it } from 'vitest';
import { clearCreatorCache, creatorPending, resolveCreators, withResolvedCreator } from '../creatorResolve.js';
import { HOUSE_CREATOR_ADDRESSES, isHouseCovenant } from '../houseCovenants.js';

const HOUSE = 'kaspa:qzndvzfdmma2q9zce0fszuencaqpjlds5h09xngrhkj0qav92rtzswaygcmk4';
const OWNER_TEST_WALLET = 'kaspa:qrmft2yka0q9h2ajvf3u9q4mhrtjds89gx86wu5c6uyhwv29uh9wkx3aekhwm';
const TX = 'ab'.repeat(32);

describe('list rows resolve their creator before they render', () => {
  beforeEach(() => clearCreatorCache());

  it('a list row with no creator stays pending, then hides once the detail names a house creator', async () => {
    const row = { tx_id: `${TX}:0`, redeem_kind: 'p2sh-htlc' };
    expect(creatorPending(row)).toBe(true);
    expect(isHouseCovenant(withResolvedCreator(row))).toBe(false);
    const calls = [];
    await resolveCreators([row], async (id) => { calls.push(id); return { tx_id: id, creator_addr: HOUSE }; });
    expect(calls).toEqual([TX]);
    expect(creatorPending(row)).toBe(false);
    expect(isHouseCovenant(withResolvedCreator(row))).toBe(true);
  });

  it('reuses the cache and asks one detail at a time', async () => {
    const rows = [{ tx_id: `${TX}:0` }, { tx_id: `${TX}:1` }, { tx_id: `${'cd'.repeat(32)}:0` }];
    let inFlight = 0;
    let peak = 0;
    const fetchDetail = async (id) => {
      inFlight += 1; peak = Math.max(peak, inFlight);
      await new Promise((r) => setTimeout(r, 5));
      inFlight -= 1;
      return { tx_id: id, creator_addr: 'kaspa:qquser' };
    };
    await resolveCreators(rows, fetchDetail);
    expect(peak).toBe(1);
    let again = 0;
    await resolveCreators(rows, async () => { again += 1; return null; });
    expect(again).toBe(0);
  });

  it('a row that already names its creator never waits', () => {
    expect(creatorPending({ tx_id: TX, creator_addr: 'kaspa:qquser' })).toBe(false);
  });

  it('the owner test wallet is an ordinary user, never house', async () => {
    expect(HOUSE_CREATOR_ADDRESSES.has(OWNER_TEST_WALLET)).toBe(false);
    const row = { tx_id: `${TX}:0` };
    await resolveCreators([row], async () => ({ creator_addr: OWNER_TEST_WALLET }));
    expect(isHouseCovenant(withResolvedCreator(row))).toBe(false);
  });
});
