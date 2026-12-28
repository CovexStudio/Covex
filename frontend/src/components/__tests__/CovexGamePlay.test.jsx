// CovexGamePlay.test.jsx - boards render from the listed row with only the actions the covenant
// allows for the viewer. Wallet mocked; nothing is signed or sent.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import fx from '../../lib/__tests__/covexGames.fixture.json';

const G = '79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798';
let me = G;

vi.mock('../WalletContext', () => ({ useWallet: () => ({ address: 'kaspa:qtest', signTransactionInputs: () => {} }) }));
vi.mock('../../lib/multiparty/kaspaAddress.js', () => ({ schnorrXonlyHexFromAddress: () => me }));

import CovexGamePlay, { CovexCoverArt } from '../CovexGamePlay.jsx';
import { checkersChallenge } from '../../lib/covexGames.js';

const html = (game, row) => renderToStaticMarkup(<CovexGamePlay game={{ key: game }}
  row={{ ...row, current_coin: { unspent: true, ...row.current_coin } }} />);
const count = (s, re) => (s.match(re) || []).length;

function startHex() {
  let b = '';
  for (let r = 0; r < 8; r += 1) for (let c = 0; c < 8; c += 1) { const d = (r + c) % 2 === 1; b += d && r < 3 ? '01' : d && r > 4 ? '03' : '00'; }
  return b;
}

beforeEach(() => { me = G; });

describe('CovexGamePlay', () => {
  it('gives the player to move seven live columns', () => {
    const s = html('connect4', fx.active_row);
    expect(s).toContain('Player 1 (you) to move.');
    expect(count(s, /aria-label="Drop in column \d"/g)).toBe(7);
    expect(count(s, /class="cgp-c4-col" disabled=""/g)).toBe(0);
    expect(s).toContain('Resign');
    expect(s).toContain('Claim on timeout');
  });
  it('locks the board for the other player', () => {
    me = fx.active_row.state.p2_pk;
    const s = html('connect4', fx.active_row);
    expect(count(s, /class="cgp-c4-col" disabled=""/g)).toBe(7);
  });
  it('offers join to a visitor on a waiting coin and cancel to its opener', () => {
    const row = { ...fx.active_row, state: fx.create.state, redeem_hex: fx.create.redeem_hex };
    me = 'cd'.repeat(32);
    expect(html('connect4', row)).toContain('Join with the same deposit');
    me = G;
    const s = html('connect4', row);
    expect(s).toContain('Cancel and take it back');
    expect(s).not.toContain('Join with the same deposit');
  });
  it('offers the payout to anyone after a result', () => {
    me = 'cd'.repeat(32);
    const s = html('connect4', { ...fx.active_row, state: { ...fx.active_row.state, phase: 2, winner: 3 } });
    expect(s).toContain('Send the payout');
    expect(s).toMatch(/Draw/);
  });
  it('shows the switch with check-in for the holder only and trigger for anyone', () => {
    const row = { ...fx.active_row, kind: 'dead_switch', state: { fee_bps: 200, interval: 864000, checkins: 1, holder_pk: G, heir_pk: 'c6'.repeat(32) } };
    const s = html('dead_switch', row);
    expect(s).toContain('Check in');
    expect(s).toContain('Pay the heir (after the deadline)');
    me = 'cd'.repeat(32);
    const v = html('dead_switch', row);
    expect(v).not.toContain('>Check in<');
    expect(v).toContain('Pay the heir (after the deadline)');
  });
  it('offers only legal checkers moves and finds a skipped capture', () => {
    const b = startHex();
    const st = { phase: 1, turn: 1, stake: 1e9, fee_bps: 200, move_window: 36000, plies: 0, winner: 0, chain_sq: 64, last_kind: 0, last_to: 64, draw_offer: 0, left1: 12, left2: 12, board: b, prev: b, p1_pk: G, p2_pk: 'c6'.repeat(32) };
    const s = html('checkers', { ...fx.active_row, kind: 'checkers', state: st });
    expect(count(s, /cgp-can/g)).toBe(4);
    expect(s).toContain('Offer a draw with this move');
    const prev = new Array(64).fill('00'); prev[19] = '01'; prev[26] = '03';
    expect(checkersChallenge({ phase: 1, turn: 2, last_kind: 1, prev: prev.join(''), board: b })).toEqual({ sq: 19, dir: 1 });
    expect(checkersChallenge({ phase: 1, turn: 2, last_kind: 1, prev: b, board: b })).toBeNull();
  });
  it('draws the three moving covers', () => {
    for (const art of ['discs', 'checkers', 'pulse']) expect(renderToStaticMarkup(<CovexCoverArt art={art} />)).toContain('<svg');
  });
});

describe.each(['connect4', 'checkers'])('existing %s boards', kind => {
  const match = (phase, legacy = true) => ({
    ...fx.active_row, kind, legacy, placement: phase === 0 ? 'waiting' : 'active',
    state: { ...fx.active_row.state, p1_pk: G, phase, turn: 1, winner: phase === 2 ? 1 : 0 },
  });

  it('refuses pre-v5 joins without losing the opener cancel or the final claim', () => {
    me = 'cd'.repeat(32);
    const old = html(kind, match(0));
    expect(old).toContain('Pre-v5');
    expect(old).not.toMatch(/Join with|Waiting for a second player|new games use|after a second player joins/);
    expect(html(kind, match(0, false))).toContain('Join with the same deposit');
    me = G;
    expect(html(kind, match(0))).toContain('Cancel and take it back');
    expect(html(kind, match(2))).toContain('Send the payout');
  });

  it('keeps an old live board inspectable without promising unsupported moves or forfeits', () => {
    const active = html(kind, match(1));
    expect(active).toContain('Pre-v5');
    expect(active).not.toMatch(/Resign|Offer a draw|Claim on timeout|to move\./);
    expect(count(active, /<button [^>]+disabled=""/g)).toBe(kind === 'checkers' ? 64 : 7);
    expect(html(kind, match(3))).not.toMatch(/Forfeit now|Reveal first mover/);
  });

  it('explains that forfeit and payout are distinct transactions', () => {
    const seated = html(kind, match(3, false));
    expect(seated).toContain('Reveal first mover');
    expect(seated).toContain('Forfeit after the move window');
    expect(seated).toContain('separate payout');
    expect(seated).not.toMatch(/automatic/i);
  });
});

it('keeps unavailable, spent or wrong-network boards out of the action panel', () => {
  for (const change of [{unspent:undefined},{unspent:null},{unspent:false},{network:'testnet-12'}]) {
    const s = html('connect4', { ...fx.active_row, current_coin: { ...fx.active_row.current_coin, ...change } });
    expect(s).toContain('Check the current mainnet coin');
    expect(s).not.toContain('<button');
  }
});

it('offers a wallet route without attempting an empty-key join', () => {
  me = '';
  const row = { ...fx.active_row, state:fx.create.state };
  expect(html('connect4', row)).toContain('Open wallet to join');
  expect(html('connect4', row)).not.toContain('Join with the same deposit');
});
