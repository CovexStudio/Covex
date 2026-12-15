// Owner t227u, t231u: a creator event is placed by exactly the rules every event uses (paid tier
// window, then locked KAS, then newest), with no special casing either way.
import { describe, it, expect } from 'vitest';
import { applyCreatorPlacement, sortPublicEvents, exploreRowKey } from '../../eventOrder.js';
import { tierRankOf, PLACEMENT_RANK } from '../../explorerSort.js';
import { creatorEventRow } from '../creatorEvents.js';

const NOW = 1_800_000_000;
const A = 'kaspa:qrmft2yka0q9h2ajvf3u9q4mhrtjds89gx86wu5c6uyhwv29uh9wkx3aekhwm';
const B = 'kaspa:qqcreatorb';
const placed = { [A]: { placement_rank: PLACEMENT_RANK.PRO, placement_expires_at: NOW + 3600, creator_tier: 'PRO' }, [B]: null };
const tvlOf = (row) => Number(row.tvl_kas) || 0;

function creator(id, owner, kas, created) {
  return creatorEventRow({ id: id.repeat(64).slice(0, 64), owner_address: owner, created_at: created, record: { name: 'E' } }, [{ value: String(kas * 1e8), unspent: true }]);
}
function builtin(key, owner, kas, created) {
  return { kind: 'event_template', key, game: { key }, creator_address: owner, tvl_kas: kas, timestamp: created };
}

describe('creator events and built-in events share one placement', () => {
  it('an equivalent creator event and built-in event get identical tier, TVL and time keys', () => {
    const c = applyCreatorPlacement(creator('a', A, 5, 100), placed);
    const b = applyCreatorPlacement(builtin('x', A, 5, 100), placed);
    expect(tierRankOf(c, NOW)).toBe(tierRankOf(b, NOW));
    expect(tvlOf(c)).toBe(tvlOf(b));
    expect(c.timestamp).toBe(b.timestamp);
    expect(c.creator_tier).toBe(b.creator_tier);
  });

  it('the shared sort orders them by tier, then TVL, then newest, whichever path they came from', () => {
    const rows = [
      applyCreatorPlacement(builtin('free-big', B, 90, 50), placed),
      applyCreatorPlacement(creator('c', B, 40, 60), placed),
      applyCreatorPlacement(creator('d', A, 1, 10), placed),
      applyCreatorPlacement(builtin('pro-mid', A, 3, 20), placed),
    ];
    const order = sortPublicEvents(rows, tvlOf, NOW).map(exploreRowKey);
    expect(order).toEqual([
      'template:pro-mid', `event:${'d'.repeat(64)}`, // paid tier first, then TVL inside it
      'template:free-big', `event:${'c'.repeat(64)}`, // then the free rows by TVL
    ]);
  });

  it('swapping which row is the creator event never changes where the row lands', () => {
    const asCreator = sortPublicEvents([applyCreatorPlacement(creator('e', A, 7, 70), placed), applyCreatorPlacement(builtin('y', B, 7, 70), placed)], tvlOf, NOW);
    const asBuiltin = sortPublicEvents([applyCreatorPlacement(builtin('e', A, 7, 70), placed), applyCreatorPlacement(creator('y', B, 7, 70), placed)], tvlOf, NOW);
    expect(asCreator.map((r) => r.creator_address)).toEqual(asBuiltin.map((r) => r.creator_address));
  });
});
