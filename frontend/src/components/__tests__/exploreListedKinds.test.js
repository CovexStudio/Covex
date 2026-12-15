import { describe, expect, it } from 'vitest';
import { exploreGames, hasLiveCoin, siteGames } from '../ExploreCovenantGames.jsx';

const coin = (id) => ({ covenant_id: id, current_coin: { tx_id: id, index: 0, unspent: true } });
const tpl = (kind, extra = {}, inst = {}) => ({ kind, title: kind, fee: null, instances: { waiting: [], active: [], finished: [], ...inst }, ...extra });

describe('Explore listing of built in kinds (owner t36u, decision t64s336)', () => {
  const body = { success: true, templates: [
    tpl('tic_match', { listed: false, moved_to: '/studio/c/abc' }, { waiting: [coin('a')] }),
    tpl('connect4', {}, { waiting: [coin('b')] }),
    tpl('pool_event', {}, { finished: [coin('c')] }),
    tpl('dead_switch', { listed: false, moved_to: 'https://evil.example/' }),
    tpl('raffle', {}, { active: [coin('r')] }),
  ] };
  it('Explore leaves out an unlisted kind and a kind with nothing waiting or active', () => {
    const keys = exploreGames(body).map((g) => g.key);
    expect(keys).toContain('connect4');
    expect(keys).toContain('raffle');
    expect(keys).not.toContain('tic_match');
    expect(keys).not.toContain('pool_event');
    expect(keys).not.toContain('dead_switch');
    expect(hasLiveCoin({ waiting: [], active: [] })).toBe(false);
  });
  it('a kind page still reads an unlisted kind and its coins, with a same site moved_to only', () => {
    const games = siteGames(body);
    const tic = games.find((g) => g.key === 'tic_match');
    expect(tic.listed).toBe(false);
    expect(tic.movedTo).toBe('/studio/c/abc');
    expect(tic.waiting).toHaveLength(1);
    const ds = games.find((g) => g.key === 'dead_switch');
    expect(ds.listed).toBe(false);
    expect(ds.movedTo).toBe('');
    expect(games.find((g) => g.key === 'connect4').listed).toBe(true);
  });
});
