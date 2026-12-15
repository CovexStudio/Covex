import { describe, it, expect } from 'vitest';
import { exploreCardHits, exploreCardIds, exploreIdPrefix } from '../exploreCardSearch.js';

const ev = {
  kind: 'creator_event',
  project: { id: '36ecda6fab' + '0'.repeat(54), record: { name: 'Board game', roots: [{ covenant_id: 'c0ffee12' + '1'.repeat(56), txid: 'abcd9876' + '2'.repeat(56) }] } },
  instances: [{ covenant_id: 'feedface' + '3'.repeat(56) }],
};
const other = { kind: 'creator_event', project: { id: '99' + '4'.repeat(62), record: { name: 'Other' } } };

describe('Explore search by id prefix', () => {
  it('reads a hex prefix and ignores words', () => {
    expect(exploreIdPrefix('36ecda6f')).toBe('36ecda6f');
    expect(exploreIdPrefix(' 36ECDA6F ')).toBe('36ecda6f');
    expect(exploreIdPrefix('abc')).toBe('');
    expect(exploreIdPrefix('raffle')).toBe('');
  });
  it('finds a card by the start of its event id, root covenant, root tx or a live instance', () => {
    for (const q of ['36ecda6f', 'c0ffee12', 'abcd9876', 'feedface', '36ecda6fab' + '0'.repeat(54)]) {
      expect(exploreCardHits([ev, other], q).map((r) => r.project.id)).toEqual([ev.project.id]);
    }
  });
  it('does not match an id in the middle', () => {
    expect(exploreCardHits([ev, other], 'da6fab00')).toEqual([]);
  });
  it('lists every id of a card once', () => {
    expect(exploreCardIds(ev)).toHaveLength(4);
  });
  it('still matches words', () => {
    expect(exploreCardHits([ev, other], 'board').map((r) => r.project.id)).toEqual([ev.project.id]);
  });
});
