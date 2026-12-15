// chessTable.js - pure helpers for the chess board page (grokbot3 gb3chessui, owner O-08 card t44s2).
//
// The covenant state is the truth: board bytes (64 squares, a1 first, codes 1-6 white P N B R Q K,
// 9-14 black), side to move, castle rights, en passant square, clocks in DAA. This file turns that
// state into a chess.js position for legal move highlights, the move list and the clock text, and
// builds the prepare-route / prepare-apply / prepare-timeout / prepare-payout request bodies.
// chess.js is loaded on demand so the eager Explore graph does not pay for it.
// Nothing here signs or sends.
import { getDaaRate } from './daa.js';

let ChessCtor = null;
let chessPending = null;

/** Load the rules engine. Safe to call more than once. boardCodes and clocks do not need it. */
export function loadChess() {
  if (ChessCtor) return Promise.resolve(ChessCtor);
  if (!chessPending) {
    chessPending = import('chess.js').then((mod) => {
      ChessCtor = mod.Chess;
      return ChessCtor;
    });
  }
  return chessPending;
}

export function chessReady() {
  return !!ChessCtor;
}

export const DAA_PER_SECOND = 10;
const LETTER = { 1: 'P', 2: 'N', 3: 'B', 4: 'R', 5: 'Q', 6: 'K' };
export const PROMO_CODE = Object.freeze({ q: 5, r: 4, b: 3, n: 2 });
export const FILES = 'abcdefgh';

export function squareName(x, y) { return `${FILES[x]}${y + 1}`; }
export function squareXY(name) { return [FILES.indexOf(name[0]), Number(name[1]) - 1]; }

/** Board hex (128 chars) to an array of 64 codes, index y * 8 + x. */
export function boardCodes(hex) {
  const h = String(hex || '');
  if (!/^[0-9a-f]{128}$/i.test(h)) return null;
  const out = [];
  for (let i = 0; i < 64; i += 1) out.push(parseInt(h.slice(i * 2, i * 2 + 2), 16));
  return out;
}

/** The piece on a square as chess.js letters ('wP', 'bK') or ''. */
export function pieceKey(code) {
  if (!code) return '';
  const white = code < 8;
  const l = LETTER[white ? code : code - 8];
  return l ? `${white ? 'w' : 'b'}${l}` : '';
}

/** FEN for the covenant state (fields from the server's decoded state). */
export function fenOf(f) {
  const codes = boardCodes(f?.board);
  if (!codes) return '';
  const rows = [];
  for (let y = 7; y >= 0; y -= 1) {
    let row = '';
    let empty = 0;
    for (let x = 0; x < 8; x += 1) {
      const k = pieceKey(codes[y * 8 + x]);
      if (!k) { empty += 1; continue; }
      if (empty) { row += empty; empty = 0; }
      row += k[0] === 'w' ? k[1] : k[1].toLowerCase();
    }
    if (empty) row += empty;
    rows.push(row);
  }
  const cr = String(f.castle_rights || '00000000');
  const bit = (i) => cr.slice(i * 2, i * 2 + 2) !== '00';
  let castle = `${bit(0) ? 'K' : ''}${bit(1) ? 'Q' : ''}${bit(2) ? 'k' : ''}${bit(3) ? 'q' : ''}`;
  if (!castle) castle = '-';
  const ep = Number(f.en_passant_idx);
  const epSq = Number.isInteger(ep) && ep >= 0 && ep < 64 ? squareName(ep % 8, Math.floor(ep / 8)) : '-';
  const turn = Number(f.turn) === 1 ? 'b' : 'w';
  return `${rows.join('/')} ${turn} ${castle} ${epSq} 0 ${Math.floor(Number(f.ply || 0) / 2) + 1}`;
}

/** A chess.js game for the state, or null when the position cannot be loaded (then the builder decides). */
export function gameOf(f) {
  const Chess = ChessCtor;
  if (!Chess) return null;
  const fen = fenOf(f);
  if (!fen) return null;
  try { return new Chess(fen); } catch {
    try { return new Chess(fen, { skipValidation: true }); } catch { return null; }
  }
}

/** Legal targets from a square: [{ to, promotion, castle, capture, san }]. */
export function targetsFrom(game, from) {
  if (!game || !from) return [];
  let moves = [];
  try { moves = game.moves({ square: from, verbose: true }); } catch { moves = []; }
  const seen = new Map();
  for (const m of moves) {
    const prev = seen.get(m.to);
    if (prev) { prev.promotion = true; continue; }
    seen.set(m.to, { to: m.to, promotion: !!m.promotion, castle: /[kq]/.test(m.flags), capture: /[ce]/.test(m.flags), san: m.san });
  }
  return [...seen.values()];
}

/** Check, mate and stalemate for the side to move, in words. */
export function positionNote(game) {
  if (!game) return '';
  try {
    if (game.isCheckmate()) return 'Checkmate';
    if (game.isStalemate()) return 'Stalemate';
    if (game.inCheck()) return 'Check';
  } catch { return ''; }
  return '';
}

/** The move between two consecutive states ({ san, from, to }), found by replaying every legal move. */
export function inferMove(prev, next) {
  const game = gameOf(prev);
  const target = String(next?.board || '').toLowerCase();
  if (!game || !target) return null;
  let moves = [];
  try { moves = game.moves({ verbose: true }); } catch { return null; }
  for (const m of moves) {
    const Chess = ChessCtor;
    if (!Chess) return null;
    const g2 = new Chess(game.fen());
    g2.move({ from: m.from, to: m.to, promotion: m.promotion });
    const codes = [];
    for (let y = 0; y < 8; y += 1) {
      for (let x = 0; x < 8; x += 1) {
        const p = g2.get(squareName(x, y));
        const base = p ? { p: 1, n: 2, b: 3, r: 4, q: 5, k: 6 }[p.type] + (p.color === 'b' ? 8 : 0) : 0;
        codes.push(base.toString(16).padStart(2, '0'));
      }
    }
    if (codes.join('') === target) return { san: m.san, from: m.from, to: m.to };
  }
  return null;
}

/** Remaining DAA of each side right now. The side to move runs from its last move. */
export function clocksNow(f, nowDaa) {
  const wl = Number(f?.white_left);
  const bl = Number(f?.black_left);
  const last = Number(f?.last_move_daa);
  const live = Number(f?.status) === 0;
  const run = live && Number.isFinite(Number(nowDaa)) && Number.isFinite(last) ? Math.max(0, Number(nowDaa) - last) : 0;
  const turn = Number(f?.turn) === 1 ? 1 : 0;
  return {
    white: Math.max(0, turn === 0 ? wl - run : wl),
    black: Math.max(0, turn === 1 ? bl - run : bl),
    running: live ? (turn === 0 ? 'white' : 'black') : null,
  };
}

/** "9:58" for remaining DAA at the measured rate. */
export function clockText(daa) {
  const s = Math.max(0, Math.floor(Number(daa) / getDaaRate()));
  const m = Math.floor(s / 60);
  return `${m}:${String(s % 60).padStart(2, '0')}`;
}

export const RESULT_TEXT = { 1: 'White wins', 2: 'Black wins', 3: 'Draw', 4: 'White won, paid out', 5: 'Black won, paid out', 6: 'Draw, paid out' };

/** Draw offer on the table: 'white' or 'black' (draw_state 4 or 5), else null. */
export function drawOffer(f) {
  const d = Number(f?.draw_state);
  return d === 4 ? 'white' : d === 5 ? 'black' : null;
}

/** The coin body every chess prepare route takes. */
export function coinBody(row) {
  const c = row?.current_coin || {};
  return { covenant_id: row.covenant_id, coin_tx_id: c.tx_id, coin_index: Number(c.index ?? 0), coin_value_sompi: Number(c.value_sompi), redeem_hex: c.redeem_hex };
}

/** prepare-route body for a board move (from/to square names) or a side action. */
export function routeBody(row, { from, to, promo = 0, action = 0, nowDaa, coinDaa }) {
  const body = { ...coinBody(row), now_daa: Number(nowDaa), coin_daa: Number(coinDaa), promo: Number(promo), action: Number(action) };
  if (from && to) { body.from = squareXY(from); body.to = squareXY(to); }
  return body;
}

/** The block DAA of the game coin from GET /address/{addr}/utxos rows, or null. */
export function coinDaaOf(rows, row) {
  const c = row?.current_coin || {};
  for (const r of Array.isArray(rows) ? rows : []) {
    const tx = String(r?.outpoint?.transactionId ?? '').toLowerCase();
    if (tx === String(c.tx_id || '').toLowerCase() && Number(r?.outpoint?.index ?? 0) === Number(c.index ?? 0)) {
      return Number((r.utxoEntry || r.entry || {}).blockDaaScore ?? NaN);
    }
  }
  return null;
}

/** Local move list per game: [{ ply, san }], kept in the browser and rebuilt from state changes. */
export function nextMoveLog(log, prevFields, nextFields) {
  const l = Array.isArray(log) ? log.slice() : [];
  if (!prevFields || !nextFields) return l;
  const p0 = Number(prevFields.ply);
  const p1 = Number(nextFields.ply);
  if (!(p1 > p0)) return l;
  if (p1 === p0 + 1 && prevFields.board !== nextFields.board) {
    const m = inferMove(prevFields, nextFields);
    l.push({ ply: p1, san: m?.san || '?', from: m?.from, to: m?.to });
  } else {
    l.push({ ply: p1, san: '…' });
  }
  return l;
}

/** Pair a move log into rows: [{ n, white, black }]. */
export function moveRows(log) {
  const rows = [];
  for (const m of Array.isArray(log) ? log : []) {
    const n = Math.ceil(m.ply / 2);
    let r = rows.find((x) => x.n === n);
    if (!r) { r = { n, white: '', black: '' }; rows.push(r); }
    if (m.ply % 2 === 1) r.white = m.san; else r.black = m.san;
  }
  return rows;
}
