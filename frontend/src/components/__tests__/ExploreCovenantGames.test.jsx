import { describe, it, expect, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';

vi.mock('../WalletContext', () => ({ useWallet: () => ({ address: '' }) }));
import ExploreCovenantGames, { GameInstanceCard, GameTemplateCard, TerminalPanel, gameInstanceItems, listedGames } from '../ExploreCovenantGames.jsx';

const CID = 'ab'.repeat(32);
const BODY = {
  success: true,
  virtual_daa_score: 1000,
  templates: [
    { kind: 'chess', title: 'Chess 10 min', listed: false, fee: { default_bps: 200 }, instances: { active: [{ covenant_id: 'cc'.repeat(32) }], waiting: [] }, create: { open: false } },
    { kind: 'tic_match', title: 'Tic tac toe match', fee: { default_bps: 200 }, instances: { active: [{ covenant_id: 'ee'.repeat(32), current_coin: { value_sompi: 200000000 }, fee_bps: 200 }], waiting: [] }, create: { open: true } },
    { kind: 'price_event', title: 'KAS higher or lower', fee: { default_bps: 200 }, instances: { active: [], waiting: [] }, create: { open: true } },
    { kind: 'pool_event', title: 'KAS price in four ranges', fee: { default_bps: 200 }, instances: { active: [], waiting: [] }, create: { open: true } },
    { kind: 'guess_cent', title: 'KAS nearest cent', fee: { default_bps: 200, cap_sompi: 5000000 }, instances: {
      waiting: [{ covenant_id: CID, current_coin: { tx_id: 'cd'.repeat(32), value_sompi: 150000000 }, fee_bps: 200 }], active: [] }, create: { open: true } },
    { kind: 'connect4', title: 'Connect 4', fee: { default_bps: 200 }, instances: { active: [], waiting: [] }, create: { open: true } },
    { kind: 'checkers', title: 'Checkers', fee: { default_bps: 200 }, instances: { active: [], waiting: [] }, create: { open: true } },
    { kind: 'dead_switch', title: "Dead man's switch", fee: { default_bps: 200 }, instances: { active: [], waiting: [] }, create: { open: true } },
  ],
};

describe('covenant games inside the Explore list (owner t37u)', () => {
  it('keeps unlisted tables (chess, O-08) off Explore and lists all 7 open kinds', () => {
    expect(listedGames(BODY).map((g) => g.key)).toEqual(['price_event', 'pool_event', 'guess_cent', 'tic_match', 'connect4', 'checkers', 'dead_switch']);
  });

  it('lists chain rows waiting first', () => {
    const items = gameInstanceItems(listedGames(BODY));
    expect(items.map((x) => [x.game.key, x.row.placement])).toEqual([['tic_match', 'active']]); // guess_cent rows are Legacy only (CC-11, v8)
  });

  it('a template card is the site card: artwork, name, tagline and one start action (owner t58u)', () => {
    for (const g of listedGames(BODY)) {
      const html = renderToStaticMarkup(<MemoryRouter><GameTemplateCard game={g} /></MemoryRouter>);
      expect(html).toContain('data-template-card="1"');
      expect(html).toContain('cs-xcard');
      expect(html).toContain(`/studio/c/${g.key}"`);
      expect(html).not.toContain('cs-live-dot');
      expect(html).not.toContain('Fee 2%');
    }
  });

  it('site kinds have no per instance card on Explore (owner t62u)', () => {
    const [w] = gameInstanceItems(listedGames(BODY));
    expect(renderToStaticMarkup(<MemoryRouter><GameInstanceCard game={w.game} row={w.row} onOpen={() => {}} /></MemoryRouter>)).toBe('');
  });

  it('the terminal states the fee range, draw rule and counts', () => {
    const html = renderToStaticMarkup(<TerminalPanel game={listedGames(BODY)[2]} />);
    expect(html).toMatch(/fee\s+0% to 50%/);
    const ng = { ...listedGames(BODY)[2], fee: { default_bps: 200, min_bps: 100, max_bps: 200 } };
    expect(renderToStaticMarkup(<TerminalPanel game={ng} />)).toMatch(/fee\s+1% to 2%/);
    expect(html).toMatch(/fee\.cap\s+0\.05 KAS/);
    expect(html).toMatch(/each player pays half on a draw/);
    expect(html).toMatch(/waiting\s+0/); // the guess_cent row is Legacy only (v8)
  });

  it('no separate section: initial SSR before load and spent view render nothing', () => {
    expect(renderToStaticMarkup(<MemoryRouter><ExploreCovenantGames /></MemoryRouter>)).toBe('');
    expect(renderToStaticMarkup(<MemoryRouter><ExploreCovenantGames spent /></MemoryRouter>)).toBe('');
  });
});
