// Owner rule t55u: Covex's own pre-made pages, events, markets or rooms never return;
// only user-published covenants appear. This file is a release blocker in the gate.
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';

const read = (p) => readFileSync(new URL(`../../../${p}`, import.meta.url), 'utf8');
const deny = JSON.parse(read('scripts/no-premade-denylist.json'));
const app = read('src/App.jsx');
const explorer = read('src/pages/Explorer.jsx');
const routeMeta = read('src/components/RouteMeta.jsx');
const sitemap = read('public/sitemap.xml');
const robots = read('public/robots.txt');
// A link to the route. Backend API paths (apiUrl('/markets')) are not links.
const routeRe = (r) => new RegExp(`(?<!apiUrl\\()["'\`]/${r}(?:["'\`/?#])`);

describe('no pre-made pages (owner rule t55u)', () => {
  it('App mounts no removed page component and imports none', () => {
    for (const name of deny.components) {
      expect(app, `<${name} mounted`).not.toMatch(new RegExp(`element=\\{<${name}[\\s/>]`));
      expect(app, `${name} imported`).not.toMatch(new RegExp(`import\\(['"]\\./pages/${name}(?:\\.jsx)?['"]\\)`));
      expect(app, `${name} imported`).not.toMatch(new RegExp(`^import ${name}\\b`, 'm'));
    }
  });

  it('every removed URL is only a redirect', () => {
    for (const r of deny.routes) {
      const lines = app.split('\n').filter((l) => l.includes(`path="/${r}`));
      expect(lines.length, `/${r} has a route row`).toBeGreaterThan(0);
      for (const line of lines) expect(line, line.trim()).toMatch(/element=\{<Navigate to=/);
    }
  });

  it('Explorer lists no house rows, halls, tables or market cards', () => {
    for (const token of [
      'chessHallRow', 'tttHallRow', 'namedPlaceholderRows', 'StandingEventCard', 'StudioMarketCard',
      'standingHitsFor', 'listedMarkets', 'MARKET_DISPLAY_NAME', 'useNamedStudioCovenants',
      'MAKER_STANDING', 'OUTCOME_STANDING', "'standing-chess'", "'standing-tictactoe'",
    ]) expect(explorer, token).not.toContain(token);
    // House game boards and seed rows come from the index, not the bundle; they are filtered by id and kind.
    expect(explorer).not.toContain('useBoardKindCovenants');
    expect(explorer).toContain('const isHouseRow = (row) =>');
    expect(explorer).toContain('!isHouseRow(c)');
    expect(explorer).toContain('!isHouseRow(row)');
    expect(explorer).not.toMatch(/\(searchResults\.standing \|\| \[\]\)\.map/);
    expect(explorer).toContain('const standing = [];');
    // Every use of the house ids is an exclusion.
    for (const line of explorer.split('\n').filter((l) => /NAMED_STUDIO_COVENANT_IDS|HOUSE_COVENANT_IDS/.test(l) && !/^import /.test(l))) {
      expect(line.trim(), line.trim()).toMatch(/^(const |\/\/|.*!(NAMED_STUDIO_COVENANT_IDS\.includes|HOUSE_COVENANT_IDS\.has)\(|.*new Set\(NAMED_STUDIO_COVENANT_IDS\)|.*HOUSE_COVENANT_IDS\.has\(bareTx\(c\.tx_id\)\)|.*if \(id && HOUSE_COVENANT_IDS\.has\(id\)\) return false)/);
    }
    expect(explorer).toMatch(/\.filter\(\(c\) => !NAMED_STUDIO_COVENANT_IDS\.includes\(bareTx\(c\.tx_id\)\)/);
    expect(explorer).toMatch(/\.filter\(\(row\) => !NAMED_STUDIO_COVENANT_IDS\.includes\(bareTx\(row\?\.tx_id\)\)/);
    expect(explorer).toMatch(/if \(item\.kind === 'standing' \|\| item\.kind === 'market'\) return false;/);
  });

  it('nav, footer, home, RouteMeta and the sitemap link to no removed route', () => {
    const appLinks = app.split('\n').filter((l) => !/<Route path=/.test(l)).join('\n');
    for (const r of deny.routes) {
      expect(appLinks, `App nav or footer links /${r}`).not.toMatch(routeRe(r));
      expect(explorer, `home links /${r}`).not.toMatch(routeRe(r));
      expect(routeMeta, `RouteMeta row for /${r}`).not.toMatch(routeRe(r));
      expect(sitemap, `sitemap lists /${r}`).not.toMatch(new RegExp(`<loc>[^<]*/${r}(?:/|<)`));
      expect(robots).not.toMatch(new RegExp(`Sitemap:[^\\n]*/${r}`));
    }
  });

  it('home and its cards carry no house site names as copy', () => {
    const card = read('src/components/EventStudioCard.jsx');
    const search = read('src/lib/eventSearch.js');
    for (const label of deny.names) {
      const lit = new RegExp(`(['"\`])${label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\1`);
      expect(explorer, label).not.toMatch(lit);
      expect(card, label).not.toMatch(lit);
      expect(search, label).not.toMatch(lit);
    }
  });

  it('house creators and room kinds are filtered everywhere and never mount a room (R4-G1)', () => {
    const lib = read('src/lib/houseCovenants.js');
    for (const addr of deny.houseCreators) expect(lib, addr).toContain(`'${addr}'`);
    for (const kind of ['chess_clock', 'tictactoe_grid']) expect(lib).toContain(`'${kind}'`);
    // A row renders only after its creator is known, then the house list decides.
    expect(explorer).toContain('const isHouseRow = (row) => creatorPending(row) || isHouseCovenant(withResolvedCreator(row));');
    expect(explorer).not.toContain('fetchChessLobby');
    expect(explorer).not.toContain('chess-tables');
    for (const path of ['/covenant/:id', '/covenant/:id/studio', '/embed/covenant/:id']) {
      const line = app.split('\n').find((l) => l.includes(`path="${path}"`));
      // Owner t273u, t277u: a RemovedPageGate may wrap the house gate; the house gate itself stays on the route.
      expect(line, path).toMatch(/element=\{(<RemovedPageGate[^>]*>)?<HouseCovenantGate>/);
      expect(line, path).toContain('<HouseCovenantGate>');
    }
    const gate = read('src/components/HouseCovenantGate.jsx');
    expect(gate).toContain('data-house-record="1"');
    expect(gate).toContain('to="/sandbox#claim"');
    expect(gate).toContain('to="/recover"');
    expect(gate).not.toMatch(/ChessHall|LuckyHall|RaffleHall|TicketBoard|Seat/);
  });
});

describe('R4-G5 public files stay neutral', () => {
  const pub = (name) => read('public/' + name);
  it('llms.txt names no removed room and no kind menu', () => {
    const text = pub('llms.txt');
    expect(text).not.toMatch(/\b(bet|wager|odds|jackpot|gambl\w*|casino|lotter\w*|pot|gate[sd]?|chess|fide|dead-?man)\b/i);
    expect(text).not.toMatch(/game updates/i);
    expect(text).not.toMatch(/pick a covenant kind/i);
    expect(text).not.toMatch(/[\u2013\u2014]/);
    expect(text).toContain('Only covenants that users publish appear on Covex.');
  });
  it('the sitemap does not list /stats, which has no route', () => {
    expect(pub('sitemap.xml')).not.toContain('https://covex.studio/stats<');
  });
});

describe('R4-G4 the Atlas links no retired kind', () => {
  it('guards both deploy link sites and drops the banned word', () => {
    const atlas = read('src/pages/Atlas.jsx');
    // CC-55 (owner t220u): the Atlas links to no deploy at all now, retired or not.
    expect(atlas).not.toContain('/sandbox?kind=');
    expect(atlas).not.toContain('gate&apos;s own list');
    const locks = read('src/lib/deployLocks.js');
    expect(locks).toContain("RETIRED_DEPLOY_KINDS = Object.freeze(['binary_oracle_select', 'conditional_pool', 'deadman'])");
  });
});

describe('R4-G10 Explore reads no retired catalogue and no house wallet', () => {
  const explorer = read('src/pages/Explorer.jsx');
  it('no market catalogue or event index read', () => {
    expect(explorer).not.toContain("apiUrl('/markets')");
    expect(explorer).not.toContain("apiUrl('/event-index')");
  });
  it('no paid-status read for a house creator', () => {
    expect(explorer).not.toContain('useStampCreatorPlacements(DRAW_CREATOR_ADDRESS');
    expect(explorer).not.toMatch(/DRAW_CREATOR_ADDRESS,\n\s*creatorAddressOf\(chessListed\)/);
    expect(explorer).toContain('!HOUSE_CREATOR_ADDRESSES.has(addr)');
  });
});

describe('R4-G9 record card fits a phone', () => {
  const gate = read('src/components/HouseCovenantGate.jsx');
  it('the card can shrink and ids are cut in the middle', () => {
    expect(gate).toContain('w-full min-w-0 max-w-2xl');
    expect(gate).toContain('{midTruncate(id)}');
    expect(gate).toContain('title={id}');
  });
});

describe("owner t71u: the owner test wallet is an ordinary user", () => {
  const OWNER_TEST_WALLET = "kaspa:qrmft2yka0q9h2ajvf3u9q4mhrtjds89gx86wu5c6uyhwv29uh9wkx3aekhwm";
  it("is in no house list and no no-premade denylist", () => {
    expect(JSON.stringify(deny)).not.toContain(OWNER_TEST_WALLET);
    expect(read("src/lib/houseCovenants.js")).not.toContain(OWNER_TEST_WALLET);
  });
});
