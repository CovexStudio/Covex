import { describe, it, expect, beforeAll } from 'vitest';
import { boardCodes, pieceKey, fenOf, gameOf, targetsFrom, inferMove, clocksNow, clockText, drawOffer, routeBody, nextMoveLog, moveRows, squareXY, positionNote, loadChess } from './chessTable.js';

const START = (() => {
  const b = new Array(64).fill(0);
  [4, 2, 3, 5, 6, 3, 2, 4].forEach((c, x) => { b[x] = c; b[56 + x] = c + 8; b[8 + x] = 1; b[48 + x] = 9; });
  return b.map((c) => c.toString(16).padStart(2, '0')).join('');
})();
const f0 = { board: START, turn: 0, status: 0, castle_rights: '01010101', en_passant_idx: -1, ply: 0, white_left: 6000, black_left: 6000, last_move_daa: 1000, draw_state: 3 };
const withMove = (f, from, to) => {
  const c = boardCodes(f.board); const [fx, fy] = squareXY(from); const [tx, ty] = squareXY(to);
  c[ty * 8 + tx] = c[fy * 8 + fx]; c[fy * 8 + fx] = 0;
  return { ...f, board: c.map((v) => v.toString(16).padStart(2, '0')).join(''), turn: 1 - f.turn, ply: f.ply + 1 };
};

describe('chessTable', () => {
  beforeAll(async () => { await loadChess(); });
  it('reads the covenant board into FEN', () => {
    expect(boardCodes(START)[4]).toBe(6);
    expect(pieceKey(14)).toBe('bK');
    expect(fenOf(f0)).toBe('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1');
  });
  it('offers legal targets only, with castling and promotion flags', () => {
    const g = gameOf(f0);
    expect(targetsFrom(g, 'e2').map((t) => t.to).sort()).toEqual(['e3', 'e4']);
    expect(targetsFrom(g, 'e1')).toEqual([]);
    const castle = { ...f0, board: START.slice(0, 10) + '0000' + START.slice(14) }; // f1 g1 empty
    expect(targetsFrom(gameOf(castle), 'e1').find((t) => t.to === 'g1')?.castle).toBe(true);
    const b = new Array(64).fill(0); b[4] = 6; b[60] = 14; b[48] = 1; // white pawn a7
    const promo = { ...f0, board: b.map((c) => c.toString(16).padStart(2, '0')).join(''), castle_rights: '00000000' };
    expect(targetsFrom(gameOf(promo), 'a7').find((t) => t.to === 'a8')?.promotion).toBe(true);
  });
  it('names the move between two states', () => {
    const f1 = withMove(f0, 'e2', 'e4');
    expect(inferMove(f0, f1)).toEqual({ san: 'e4', from: 'e2', to: 'e4' });
    const log = nextMoveLog(nextMoveLog([], f0, f1), f1, withMove(f1, 'e7', 'e5'));
    expect(moveRows(log)).toEqual([{ n: 1, white: 'e4', black: 'e5' }]);
  });
  it('runs only the clock of the side to move', () => {
    const c = clocksNow(f0, 1600);
    expect(c).toEqual({ white: 5400, black: 6000, running: 'white' });
    expect(clockText(5400)).toBe('9:00');
    expect(clocksNow({ ...f0, status: 1 }, 99999).running).toBe(null);
  });
  it('builds the route body with [x,y] squares', () => {
    const row = { covenant_id: 'c', current_coin: { tx_id: 't', index: 0, value_sompi: 5, redeem_hex: 'aa' } };
    const b = routeBody(row, { from: 'e2', to: 'e4', nowDaa: 10, coinDaa: 9 });
    expect(b.from).toEqual([4, 1]); expect(b.to).toEqual([4, 3]); expect(b.coin_value_sompi).toBe(5);
    expect(routeBody(row, { action: 3, nowDaa: 1, coinDaa: 1 }).from).toBeUndefined();
  });
  it('reads draw offers and check', () => {
    expect(drawOffer({ draw_state: 4 })).toBe('white');
    expect(drawOffer({ draw_state: 3 })).toBe(null);
    expect(positionNote(gameOf(f0))).toBe('');
  });
});
