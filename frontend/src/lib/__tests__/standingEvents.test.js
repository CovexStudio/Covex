import { createElement } from 'react';
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { drawCreatorAddress, openPool, poolAddress } from '../pool10k.js';
import { sortPublicEvents } from '../eventOrder.js';
import {
  CHESS_EVENT_TX,
  DRAW_CREATOR_ADDRESS,
  DRAW_POOL_ADDRESS,
  LOCK_PENDING,
  creatorWallet,
  lockedKasFromBalance,
  lockedValueFoot,
  standingEventRows,
} from '../standingEvents.js';
import EventStudioCard from '../../components/EventStudioCard.jsx';

const read = (rel) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');

const PUBLISHER = 'kaspa:qzndvzfdmma2q9zce0fszuencaqpjlds5h09xngrhkj0qav92rtzswaygcmk4';
const CHESS_SEAT = 'kaspa:prdl8zrg4gda0yqff72eusewqxnau82mcgtxy6lpaaxqx75eyfnfceacqymfu';
const now = 1_790_000_000;

function card(props) {
  return renderToStaticMarkup(
    createElement(MemoryRouter, null, createElement(EventStudioCard, props)),
  );
}

describe('standing event marks', () => {
  it('pins the draw creator and the pool address to the script', () => {
    expect(DRAW_CREATOR_ADDRESS).toBe(drawCreatorAddress());
    expect(DRAW_CREATOR_ADDRESS).toBe(PUBLISHER);
    expect(DRAW_POOL_ADDRESS).toBe(poolAddress(openPool()));
    expect(DRAW_POOL_ADDRESS.startsWith('kaspa:p')).toBe(true);
    expect(CHESS_EVENT_TX).toBe('6fedfc58cd64d7147af887cd481958bd3f97c4be5d4f0d965ac944936e2f3779');
  });

  it('keeps a script-hash address off the creator line', () => {
    expect(creatorWallet(CHESS_SEAT)).toBe(DRAW_CREATOR_ADDRESS);
    expect(creatorWallet(DRAW_POOL_ADDRESS)).toBe(DRAW_CREATOR_ADDRESS);
    expect(creatorWallet('')).toBe(DRAW_CREATOR_ADDRESS);
    expect(creatorWallet(PUBLISHER)).toBe(PUBLISHER);
  });

  it('shows a live lock and refuses to print 0 for a failed read', () => {
    expect(lockedKasFromBalance({ status: 'ok', kas: 2 })).toBe(2);
    expect(lockedKasFromBalance({ status: 'ok', kas: 0 })).toBe(0);
    expect(lockedKasFromBalance({ status: 'error', kas: 0 })).toBe(null);
    expect(lockedKasFromBalance({ status: 'loading', kas: null })).toBe(null);
    expect(lockedKasFromBalance(undefined)).toBe(null);
    expect(lockedValueFoot(2)).toBe('2 KAS');
    expect(lockedValueFoot(0)).toBe('0 KAS');
    expect(lockedValueFoot(null)).toBe(LOCK_PENDING);
  });

  it('stamps a tier only from a live paid window and sorts by that lock', () => {
    const blind = standingEventRows({
      drawBalance: { status: 'loading' },
      chessCreator: CHESS_SEAT,
      chessLockedKas: 3,
    });
    expect(blind.every((row) => row.creator_address === PUBLISHER)).toBe(true);
    expect(blind.every((row) => row.creator_tier === undefined)).toBe(true);
    expect(blind.map((row) => row.id)).toEqual(expect.arrayContaining([
      'standing-draw', 'standing-chess', 'standing-tictactoe', 'standing-open',
      'standing-public-lock', 'standing-night-reveal', 'standing-two-paths',
    ]));
    expect(blind.find((row) => row.id === 'standing-draw').locked_kas).toBe(null);
    expect(blind.find((row) => row.id === 'standing-chess').locked_kas).toBe(3);
    expect(blind.find((row) => row.id === 'standing-open').locked_kas).toBe(0);

    const placed = standingEventRows({
      drawBalance: { status: 'ok', kas: 2 },
      chessCreator: PUBLISHER,
      chessLockedKas: 3,
      placementByAddress: {
        [PUBLISHER]: { placement_rank: 100, placement_expires_at: now + 10, creator_tier: 'MAX' },
      },
    });
    expect(placed.every((row) => row.creator_tier === 'MAX')).toBe(true);
    const order = sortPublicEvents([
      { id: 'later', tvl_kas: 5, placement_rank: 100, placement_expires_at: now + 10 },
      ...placed,
    ], (row) => Number(row.tvl_kas) || 0, now).map((row) => row.id);
    expect(order[0]).toBe('later');
    expect(order).toEqual(expect.arrayContaining([
      'standing-chess', 'standing-draw', 'standing-open',
      'standing-public-lock', 'standing-night-reveal', 'standing-two-paths',
    ]));
  });

  it('renders the wallet, the tier, and the locked amount on each standing face', () => {
    const draw = card({
      to: '/raffle',
      name: '10,000 KAS draw',
      hook: '10 KAS is one ticket.',
      status: 'Open',
      foot: '2 KAS',
      creatorAddress: PUBLISHER,
      creatorTier: 'MAX',
    });
    const chess = card({
      to: '/chess',
      name: 'Kaspa Chess',
      hook: 'A live board.',
      status: 'Open',
      foot: '3 KAS',
      creatorAddress: PUBLISHER,
      creatorTier: 'MAX',
    });
    const open = card({
      to: '/markets',
      name: 'Open a prediction',
      hook: 'Book a question.',
      status: 'Open',
      foot: '0 KAS',
      creatorAddress: PUBLISHER,
      creatorTier: 'MAX',
    });
    const chromeOrder = (html) => {
      const title = html.indexOf('<h3');
      const tvl = html.indexOf('data-event-chrome="tvl"');
      expect(title).toBeGreaterThan(-1);
      expect(tvl).toBeGreaterThan(title);
      expect(html).not.toContain('data-event-chrome="creator"');
      expect(html).toContain('data-event-chrome="tags"');
      expect(html).not.toContain('data-event-chrome="status"');
      expect(html).not.toContain('data-event-chrome="icon"');
    };
    for (const html of [draw, chess, open]) {
      expect(html).toContain('min-h-[13.5rem]');
      expect(html).toContain(PUBLISHER);
      expect(html).toContain('data-event-tier="MAX"');
      expect(html).toContain('>Max</span>');
      expect(html).not.toContain('$');
      chromeOrder(html);
    }
    expect(draw).toContain('>2 KAS</span>');
    expect(draw).not.toContain('10 KAS a ticket');
    expect(chess).toContain('>3 KAS</span>');
    expect(open).toContain('>0 KAS</span>');
    const pending = card({
      to: '/chess',
      name: 'Kaspa Chess',
      hook: 'A live board.',
      status: 'Open',
      foot: 'Reading the lock',
      creatorAddress: PUBLISHER,
      creatorTier: 'MAX',
    });
    expect(pending).toContain('>-</span>');
    expect(pending).not.toContain('0 KAS');
    const quoted = card({
      to: '/chess',
      name: 'Kaspa Chess',
      hook: 'A live board.',
      status: 'Awaiting resolution',
      foot: '3 KAS · $0.04455',
      creatorAddress: PUBLISHER,
      creatorTier: 'MAX',
    });
    expect(quoted).toContain('>3 KAS</span>');
    expect(quoted).not.toContain('>Awaiting</span>');
    expect(quoted).not.toContain('$');
    expect(quoted).not.toContain('0.04455');
    const lucky = card({
      to: '/covenant/d294',
      name: 'Lucky Kaspian',
      hook: 'Fifty seats.',
      status: 'Open',
      foot: '4 KAS',
      live: {
        meter: { filled: 2, total: 50, pct: 4 },
        facts: [{ label: 'Open', value: '48' }, { label: 'A place', value: '1 KAS' }],
      },
    });
    expect(lucky).toContain('data-event-chrome="live"');
    expect(lucky).toContain('data-event-face="lock"');
    expect(lucky).toContain('Lucky Kaspian');
    expect(lucky).toContain('Fifty seats.');
    expect(lucky).toContain('2 / 50');
    expect(lucky).toContain('>48</p>');
    expect(lucky).toContain('1 KAS');
    const king = card({
      to: '/covenant/2a35',
      name: 'Raffle King',
      hook: 'Ten seats.',
      status: 'Open',
      foot: '12 KAS',
      live: {
        meter: { filled: 1, total: 10, pct: 10 },
        facts: [{ label: 'Open', value: '9' }, { label: 'A place', value: '10 KAS' }],
      },
    });
    expect(king).toContain('data-event-face="lock"');
    expect(king).toContain('Raffle King');
    const switchCard = card({
      to: '/covenant/f010',
      name: "Deadman's Switch",
      hook: 'Owner or heir.',
      status: 'Open',
      foot: '1 KAS',
    });
    expect(switchCard).toContain('data-event-face="lock"');
    expect(switchCard).toContain('Deadman');
    expect(switchCard).toContain('Owner or heir.');
    expect(switchCard).not.toContain('Arm the switch');
    const studioChess = card({
      to: '/covenant/chess',
      name: 'Chess',
      hook: 'Two seats of 1 KAS.',
      status: 'Open',
      foot: '1 KAS',
      kind: 'chess_clock',
    });
    expect(studioChess).toContain('data-event-face="lock"');
    expect(studioChess).toContain('>Chess</h3>');
    expect(studioChess).toContain('Two seats of 1 KAS.');
    expect(studioChess).not.toContain('data-chess-card="board"');
    expect(studioChess).not.toContain('data-chess-mini');
    expect(studioChess).not.toContain('Open this table');
    expect(studioChess).not.toContain('Stake · DAA');
    expect(studioChess).not.toContain('3,000 DAA');
    expect(studioChess).not.toContain('Set stake and clock');
    const hallChess = card({
      to: '/chess',
      name: 'Kaspa Chess',
      hook: 'Two equal seats.',
      status: 'Open',
      kind: 'chess',
    });
    expect(hallChess).toContain('data-event-face="lock"');
    expect(hallChess).toContain('Kaspa Chess');
    expect(hallChess).toContain('Two equal seats.');
    expect(hallChess).not.toContain('data-chess-mini');
    expect(hallChess).not.toContain('Your stake');
    const openChess = card({
      to: '/covenant/table',
      name: 'Chess Table',
      hook: 'The table the builder published.',
      status: 'Active',
      foot: '1 KAS',
      kind: 'chess_clock',
      image: '/event-photos/chess-table.jpg',
    });
    expect(openChess).toContain('data-event-face="lock"');
    expect(openChess).toContain('Chess Table');
    expect(openChess).toContain('The table the builder published.');
    expect(openChess).toContain('/event-photos/chess-table.jpg');
    expect(openChess).not.toContain('data-chess-mini');
    expect(openChess).not.toContain('Set stake and clock');
    expect(openChess).toContain('data-event-chrome="tvl"');
    const bare = card({
      to: '/covenant/abc',
      name: 'Quiet Desk',
      hook: 'One key. The coin stays locked until that key signs.',
      status: 'Open',
      foot: '4 KAS',
      creatorAddress: PUBLISHER,
      creatorTier: 'BUILDER',
      plain: true,
    });
    expect(bare).toContain('data-event-plain="1"');
    expect(bare).toContain('data-event-tier="BUILDER"');
    expect(bare).toContain('>Builder</span>');
    expect(bare).toContain(PUBLISHER);
    expect(bare).toContain('>4 KAS</span>');
    expect(bare).not.toContain('<img');
    expect(bare).not.toContain('/event-photos/site-quietdesk.jpg');
    expect(bare).not.toContain('border-l-2');
    expect(bare).not.toContain('h-1 ');
    const unpaid = card({
      to: '/covenant/abc',
      name: 'Quiet Desk',
      hook: 'One key.',
      status: 'Open',
      foot: '4 KAS',
      creatorAddress: PUBLISHER,
      creatorTier: 'FREE',
      plain: true,
    });
    expect(unpaid).toContain('data-event-tier="FREE"');
    expect(unpaid).toContain('>Free</span>');
    expect(unpaid).not.toContain('>EXPLORER</span>');
    const pro = card({
      to: '/covenant/abc',
      name: 'Quiet Desk',
      hook: 'One key.',
      status: 'Open',
      foot: '1 KAS',
      creatorAddress: PUBLISHER,
      creatorTier: 'PRO',
      plain: true,
    });
    expect(pro).toContain('data-event-tier="PRO"');
    expect(pro).toContain('>Pro</span>');
  });

  it('keeps the three doors wired in Explore without pulling in the draw script', () => {
    const explorer = read('../../pages/Explorer.jsx');
    const face = read('../../components/EventStudioCard.jsx');
    expect(explorer).not.toMatch(/from ['"][^'"]*pool10k/);
    expect(explorer).not.toContain('DRAW_POOL_ADDRESS');
    expect(explorer).toContain('hasStudioUI(c, studioCatalog)');
    expect(explorer).toContain('function isClosedPlayEvent(c)');
    expect(explorer).toContain('.filter((c) => c.interactive && !isClosedPlayEvent(c))');
    expect(explorer).not.toContain('...standingRows,');
    expect(explorer).not.toContain('DRAW_CREATOR_ADDRESS');
    // Owner rule t55u: the standing door cards are gone from Explore.
    expect(explorer).not.toContain('function StandingEventCard');
    expect(explorer).not.toContain('chessHallRow');
    expect(explorer).not.toContain('foot="Play a table"');
    expect(explorer).not.toContain('foot="Use your booking"');
    expect(explorer).not.toContain('foot="10 KAS a ticket"');
    expect(explorer).toContain('grid grid-cols-1 items-stretch gap-4 md:grid-cols-3');
    expect(explorer).toMatch(/\[\.\.\.interactiveFeatured, \.\.\.interactiveStandard\]/);
    expect(explorer).toContain('.filter((c) => c.interactive && !isClosedPlayEvent(c))');
    expect(face).not.toContain('10 KAS a ticket');
    expect(face).toContain('min-h-[13.5rem]');
    expect(face).not.toContain('data-event-chrome="creator"');
    expect(face).toContain('data-event-tier');
    expect(face).toContain('const bare = plain');
    expect(face).not.toContain('ChessMiniBoard');
    expect(face).not.toContain('3,000 DAA');
    expect(face).not.toContain('Set stake and clock');
    expect(explorer).toContain('plain={!item.designed}');
    expect(explorer).toContain('featured={!!item.designed}');
    expect(face).toContain('data-event-chrome="tvl"');
    expect(face).not.toContain('data-event-chrome="status"');
    expect(face).toContain('data-event-chrome="tags"');
    expect(face).toContain('data-event-chrome="live"');
    expect(face).toContain('data-event-face');
    expect(face).not.toContain('variant="start"');
    expect(face).not.toContain('variant="empty"');
    expect(face).toContain('data-event-chrome="invite"');
    expect(face).toContain('eventCardTvl(foot)');
    expect(face).not.toContain('formatUsd');
    expect(face).not.toContain('eventValueFoot');
    expect(explorer).not.toContain('eventValueFoot');
    expect(explorer).not.toContain('/attestor/feed/');
    expect(explorer).not.toContain('Payment stays closed. 10 KAS would be one ticket. This page will not take KAS.');
    expect(explorer).not.toContain('ten times the chance');
    expect(explorer).not.toContain("eventHook('Kaspa Chess')");
    expect(explorer).not.toContain('Someone is waiting');
    expect(explorer).not.toContain('Two equal sides. Thirty minutes each. The script pays the side that wins under the rules. 2% fee.');
    expect(explorer).not.toContain('Will Kaspa print a new high before 2027? New tickets stay closed. This page will not broadcast a settlement.');
    expect(explorer).not.toContain('The owner can refresh this lock. The heir can claim only after the timer.');
    expect(explorer).toContain("if (PARTICIPATION_CLOSED.has(name)) return 'Closed'");
    expect(explorer).not.toContain('Open the page to see what this is and how to take part.');
    expect(explorer).not.toContain('assigned when a table opens');
    expect(explorer).not.toContain('Open the board and take a seat.');
    // Owner rule t55u: house door cards, halls and their hooks are gone from Explore.
    expect(explorer).not.toContain('function StandingEventCard');
    expect(explorer).not.toContain("id: 'standing-chess'");
    expect(explorer).not.toContain("id: 'standing-tictactoe'");
    expect(explorer).not.toContain('tttHallRow');
    expect(explorer).not.toContain('chessHallRow');
    expect(explorer).not.toContain("to=\"/tictactoe\"");
    expect(explorer).not.toContain("eventHook('Tic-tac-toe')");
    const pages = readFileSync(new URL('../outcomePages.js', import.meta.url), 'utf8');
    expect(pages).not.toContain('The Public Lock');
    expect(pages).toContain('NIGHT_REVEAL_TX');
    expect(pages).not.toContain('Two Paths');
    expect(pages).toContain('PUBLIC_LOCK_TX');
    expect(pages).toContain('TWO_PATHS_TX');
  });
});
