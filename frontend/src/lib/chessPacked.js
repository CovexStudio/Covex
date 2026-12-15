// Packed FIDE board for the Kaspa chess machine.
// chess.js is the UI preview. This packer is what the next lock commits.

import { Chess } from 'chess.js';
import { blake2b } from '@noble/hashes/blake2b';

export const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
export const START_FEN_STD = START_FEN;
export const DAA_PER_SEC = 10;
export const CLOCK_SECONDS = 30 * 60;
export const CLOCK_DAA = CLOCK_SECONDS * DAA_PER_SEC; // 18000 DAA = 30 minutes at 10 BPS
export const FEE_BPS = 200;
export const STATE_LEN = 160;

const EMPTY = 0;
const W_P = 1, W_N = 2, W_B = 3, W_R = 4, W_Q = 5, W_K = 6;
const B_P = 7, B_N = 8, B_B = 9, B_R = 10, B_Q = 11, B_K = 12;
const FEN_TO_NIB = Object.freeze({
  P: W_P, N: W_N, B: W_B, R: W_R, Q: W_Q, K: W_K,
  p: B_P, n: B_N, b: B_B, r: B_R, q: B_Q, k: B_K,
});
const NIB_TO_FEN = Object.freeze({
  [W_P]: 'P', [W_N]: 'N', [W_B]: 'B', [W_R]: 'R', [W_Q]: 'Q', [W_K]: 'K',
  [B_P]: 'p', [B_N]: 'n', [B_B]: 'b', [B_R]: 'r', [B_Q]: 'q', [B_K]: 'k',
});

export const BRANCH = Object.freeze({
  MOVE: 1,
  RESIGN: 2,
  DRAW: 3,
  TIMEOUT: 4,
  JOIN: 5,
  REFUND: 6,
  REVEAL: 7,
});

function u16(n) {
  const v = Number(n) & 0xffff;
  return Uint8Array.from([v & 0xff, (v >> 8) & 0xff]);
}
function u32(n) {
  const v = Number(n) >>> 0;
  return Uint8Array.from([v & 0xff, (v >> 8) & 0xff, (v >> 16) & 0xff, (v >> 24) & 0xff]);
}
function u64(n) {
  let v = BigInt(n);
  const out = new Uint8Array(8);
  for (let i = 0; i < 8; i += 1) {
    out[i] = Number(v & 0xffn);
    v >>= 8n;
  }
  return out;
}
function ru16(b, i) { return b[i] | (b[i + 1] << 8); }
function ru32(b, i) { return (b[i] | (b[i + 1] << 8) | (b[i + 2] << 16) | (b[i + 3] << 24)) >>> 0; }
function ru64(b, i) {
  let v = 0n;
  for (let k = 0; k < 8; k += 1) v |= BigInt(b[i + k]) << (8n * BigInt(k));
  return v;
}

export function sq(file, rank) { return rank * 8 + file; }
export function fileOf(s) { return s & 7; }
export function rankOf(s) { return s >> 3; }
export function algToSq(alg) {
  const a = String(alg || '').toLowerCase();
  if (!/^[a-h][1-8]$/.test(a)) throw new Error(`bad square ${alg}`);
  return sq(a.charCodeAt(0) - 97, a.charCodeAt(1) - 49);
}
export function sqToAlg(s) {
  return `${String.fromCharCode(97 + fileOf(s))}${rankOf(s) + 1}`;
}

export function packBoardFromFen(fen) {
  const board = new Uint8Array(32);
  const placement = String(fen || START_FEN_STD).split(' ')[0];
  let i = 0;
  for (const ch of placement) {
    if (ch === '/') continue;
    if (ch >= '1' && ch <= '8') {
      i += Number(ch);
      continue;
    }
    const nib = FEN_TO_NIB[ch];
    if (!nib) throw new Error(`bad fen piece ${ch}`);
    const sqIndex = sq(i % 8, 7 - Math.floor(i / 8));
    const byte = sqIndex >> 1;
    if (sqIndex & 1) board[byte] = (board[byte] & 0xf0) | nib;
    else board[byte] = (board[byte] & 0x0f) | (nib << 4);
    i += 1;
  }
  if (i !== 64) throw new Error('fen does not cover 64 squares');
  return board;
}

export function pieceAt(board, s) {
  const byte = board[s >> 1];
  return (s & 1) ? (byte & 0x0f) : (byte >> 4);
}

export function setPiece(board, s, nib) {
  const byteI = s >> 1;
  if (s & 1) board[byteI] = (board[byteI] & 0xf0) | (nib & 0x0f);
  else board[byteI] = (board[byteI] & 0x0f) | ((nib & 0x0f) << 4);
}

export function isWhite(nib) { return nib >= W_P && nib <= W_K; }
export function isBlack(nib) { return nib >= B_P && nib <= B_K; }

export function boardToFenPlacement(board) {
  let fen = '';
  for (let rank = 7; rank >= 0; rank -= 1) {
    let empty = 0;
    for (let file = 0; file < 8; file += 1) {
      const nib = pieceAt(board, sq(file, rank));
      if (!nib) {
        empty += 1;
        continue;
      }
      if (empty) {
        fen += String(empty);
        empty = 0;
      }
      fen += NIB_TO_FEN[nib];
    }
    if (empty) fen += String(empty);
    if (rank) fen += '/';
  }
  return fen;
}

export function emptyKey() { return new Uint8Array(32); }

export function encodeState({
  board,
  turn,
  castling,
  ep,
  halfmove,
  fullmove,
  lastDaa,
  whiteLeft,
  blackLeft,
  whiteKey,
  blackKey,
  feeKey,
  stakeSompi,
  round,
  phase,
} = {}) {
  const out = new Uint8Array(STATE_LEN);
  out.set(board || packBoardFromFen(START_FEN_STD), 0);
  out[32] = turn === 'b' || turn === 1 ? 1 : 0;
  out[33] = Number(castling || 0) & 0x0f;
  out[34] = ep == null || ep < 0 ? 0 : (Number(ep) + 1) & 0xff;
  out[35] = Number(halfmove || 0) & 0xff;
  out.set(u16(fullmove || 1), 36);
  out.set(u64(lastDaa || 0), 38);
  out.set(u32(whiteLeft == null ? CLOCK_DAA : whiteLeft), 46);
  out.set(u32(blackLeft == null ? CLOCK_DAA : blackLeft), 50);
  out.set(whiteKey || emptyKey(), 54);
  out.set(blackKey || emptyKey(), 86);
  out.set(feeKey || emptyKey(), 118);
  out.set(u64(stakeSompi || 0), 150);
  out.set(u16(round || 0), 158);
  if (phase != null) out[33] = (out[33] & 0x0f) | ((Number(phase) & 0x03) << 4);
  return out;
}

export const PHASE = Object.freeze({ SEEKING: 0, LIVE: 1, SETTLED: 2, COLOR: 3 });

export function decodeState(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length < STATE_LEN) {
    throw new Error('chess state is short');
  }
  const board = bytes.slice(0, 32);
  const turn = bytes[32] ? 'b' : 'w';
  const castling = bytes[33] & 0x0f;
  const phase = (bytes[33] >> 4) & 0x03;
  const epRaw = bytes[34];
  return {
    board,
    turn,
    castling,
    phase,
    ep: epRaw === 0 ? -1 : epRaw - 1,
    halfmove: bytes[35],
    fullmove: ru16(bytes, 36),
    lastDaa: ru64(bytes, 38),
    whiteLeft: ru32(bytes, 46),
    blackLeft: ru32(bytes, 50),
    whiteKey: bytes.slice(54, 86),
    blackKey: bytes.slice(86, 118),
    feeKey: bytes.slice(118, 150),
    stakeSompi: ru64(bytes, 150),
    round: ru16(bytes, 158),
  };
}

export function castlingFen(mask) {
  let s = '';
  if (mask & 1) s += 'K';
  if (mask & 2) s += 'Q';
  if (mask & 4) s += 'k';
  if (mask & 8) s += 'q';
  return s || '-';
}

export function parseCastling(fenRights) {
  const s = String(fenRights || '');
  let m = 0;
  if (s.includes('K')) m |= 1;
  if (s.includes('Q')) m |= 2;
  if (s.includes('k')) m |= 4;
  if (s.includes('q')) m |= 8;
  return m;
}

export function stateToFen(state) {
  const ep = state.ep >= 0 ? sqToAlg(state.ep) : '-';
  return `${boardToFenPlacement(state.board)} ${state.turn} ${castlingFen(state.castling)} ${ep} ${state.halfmove} ${state.fullmove}`;
}

export function fenToPartial(fen) {
  const parts = String(fen || START_FEN_STD).split(' ');
  const ep = parts[3] && parts[3] !== '-' ? algToSq(parts[3]) : -1;
  return {
    board: packBoardFromFen(fen),
    turn: parts[1] === 'b' ? 'b' : 'w',
    castling: parseCastling(parts[2]),
    ep,
    halfmove: Number(parts[4] || 0),
    fullmove: Number(parts[5] || 1),
  };
}

export function feeSompi(stakeSompi) {
  const total = BigInt(stakeSompi) * 2n;
  return (total * BigInt(FEE_BPS)) / 10000n;
}

export function winnerSompi(stakeSompi) {
  return BigInt(stakeSompi) * 2n - feeSompi(stakeSompi);
}

export function drawShareSompi(stakeSompi) {
  const total = BigInt(stakeSompi) * 2n;
  const fee = feeSompi(stakeSompi);
  return (total - fee) / 2n;
}

export function clocksAfterMove(state, nowDaa) {
  const now = BigInt(nowDaa);
  const last = BigInt(state.lastDaa);
  const used = now > last ? Number(now - last) : 0;
  const whiteLeft = state.turn === 'w' ? Math.max(0, state.whiteLeft - used) : state.whiteLeft;
  const blackLeft = state.turn === 'b' ? Math.max(0, state.blackLeft - used) : state.blackLeft;
  return { whiteLeft, blackLeft, used };
}

export function timeoutExpired(state, nowDaa) {
  const { whiteLeft, blackLeft } = clocksAfterMove(state, nowDaa);
  return state.turn === 'w' ? whiteLeft <= 0 : blackLeft <= 0;
}

function piecesOf(game, color) {
  return game.board().flat().filter((square) => square && square.color === color);
}

/** FIDE 6.9: flag is a loss unless the other side can still checkmate by any legal series. */
export function canPossiblyMate(game, color) {
  const types = piecesOf(game, color).map((piece) => piece.type);
  if (types.some((type) => type === 'q' || type === 'r' || type === 'p')) return true;
  const bishops = types.filter((type) => type === 'b').length;
  const knights = types.filter((type) => type === 'n').length;
  if (bishops >= 2) return true;
  if (bishops >= 1 && knights >= 1) return true;
  if (knights >= 2) return true;
  return false;
}

export function colorCommit(secret) {
  return blake2b(secret, { dkLen: 32 });
}

export function colorBit(secret, nonce) {
  const a = secret instanceof Uint8Array ? secret : new Uint8Array(secret);
  const b = nonce instanceof Uint8Array ? nonce : new Uint8Array(nonce);
  const acc = new Uint8Array(a.length + b.length);
  acc.set(a, 0);
  acc.set(b, a.length);
  return blake2b(acc, { dkLen: 32 })[0] & 1;
}

export function positionOutcome(state) {
  if (!state || state.phase !== PHASE.LIVE) return { kind: 'play' };
  const game = new Chess(stateToFen(state));
  if (game.isCheckmate()) {
    return { kind: 'mate', winner: state.turn === 'w' ? 'b' : 'w' };
  }
  if (game.isStalemate()) return { kind: 'draw', reason: 'stalemate' };
  if (game.isInsufficientMaterial()) return { kind: 'draw', reason: 'insufficient' };
  if (game.isDraw()) return { kind: 'draw', reason: 'draw' };
  return { kind: 'play' };
}

export function flagOutcome(state, nowDaa) {
  if (!timeoutExpired(state, nowDaa)) return { kind: 'play' };
  const game = new Chess(stateToFen(state));
  const waiting = state.turn === 'w' ? 'b' : 'w';
  if (!canPossiblyMate(game, waiting)) return { kind: 'draw', reason: 'flag-insufficient' };
  return { kind: 'timeout', winner: waiting };
}

export function toMoveKey(state) {
  return state.turn === 'w' ? state.whiteKey : state.blackKey;
}

export function waitingKey(state) {
  return state.turn === 'w' ? state.blackKey : state.whiteKey;
}

export function deadlineDaa(state) {
  const left = state.turn === 'w' ? state.whiteLeft : state.blackLeft;
  return BigInt(state.lastDaa) + BigInt(left);
}

/**
 * Apply a FIDE move and write the next packed state.
 * chess.js is the rules engine. The next lock commits this packed result.
 */
export function applyLegalMove(state, uci, nowDaa) {
  const fen = stateToFen(state);
  const game = new Chess(fen);
  const from = String(uci).slice(0, 2);
  const to = String(uci).slice(2, 4);
  const promotion = String(uci).slice(4, 5) || undefined;
  let mv;
  try {
    mv = game.move({ from, to, promotion: promotion || undefined });
  } catch {
    mv = null;
  }
  if (!mv) throw new Error('that ply is not legal in this position');
  const clocks = clocksAfterMove(state, nowDaa);
  if (state.turn === 'w' && clocks.whiteLeft <= 0) throw new Error('white flagged before this ply');
  if (state.turn === 'b' && clocks.blackLeft <= 0) throw new Error('black flagged before this ply');
  const nextFen = game.fen();
  const partial = fenToPartial(nextFen);
  let whiteLeft = clocks.whiteLeft;
  let blackLeft = clocks.blackLeft;
  if (game.isCheckmate()) {
    if (mv.color === 'w') blackLeft = 0;
    else whiteLeft = 0;
  }
  return {
    state: encodeState({
      ...state,
      ...partial,
      lastDaa: nowDaa,
      whiteLeft,
      blackLeft,
      phase: PHASE.LIVE,
    }),
    move: mv,
    fen: nextFen,
    over: game.isGameOver(),
    checkmate: game.isCheckmate(),
    draw: game.isDraw(),
    stalemate: game.isStalemate(),
    insufficient: game.isInsufficientMaterial(),
    threefold: game.isThreefoldRepetition(),
    fifty: game.isDraw() && game.isGameOver() && !game.isCheckmate() && game.history().length,
    winner: game.isCheckmate() ? (mv.color === 'w' ? 'white' : 'black') : (game.isDraw() ? 'draw' : null),
    pgn: game.pgn(),
  };
}

export function resignPackedState(state) {
  return encodeState({
    ...state,
    whiteLeft: state.turn === 'w' ? 0 : state.whiteLeft,
    blackLeft: state.turn === 'b' ? 0 : state.blackLeft,
    lastDaa: state.lastDaa,
  });
}

const DEFAULT_COLOR_SECRET = Uint8Array.from({ length: 32 }, (_, i) => i + 7);

function clockOrDefault(clockDaa) {
  const n = Number(clockDaa);
  if (!Number.isFinite(n) || n < 600) return CLOCK_DAA;
  return Math.min(Math.floor(n), 8_640_000);
}

export function startSeekingState({ whiteKey, feeKey, stakeSompi, nowDaa, round = 0, colorCommit: commit, clockDaa }) {
  const partial = fenToPartial(START_FEN_STD);
  const colorHash = commit instanceof Uint8Array && commit.length === 32
    ? commit
    : colorCommit(DEFAULT_COLOR_SECRET);
  const clock = clockOrDefault(clockDaa);
  return encodeState({
    ...partial,
    lastDaa: nowDaa,
    whiteLeft: clock,
    blackLeft: clock,
    whiteKey,
    blackKey: colorHash,
    feeKey: feeKey || whiteKey,
    stakeSompi,
    round,
    phase: PHASE.SEEKING,
  });
}

export function pendingJoinState(state, joinerKey, nonce, nowDaa) {
  if (state.phase !== PHASE.SEEKING) throw new Error('this table already has a second seat');
  if (!(joinerKey instanceof Uint8Array) || joinerKey.length !== 32) throw new Error('joiner key must be 32 bytes');
  if (!(nonce instanceof Uint8Array) || nonce.length !== 32) throw new Error('color nonce must be 32 bytes');
  return encodeState({
    board: nonce,
    turn: 'w',
    castling: 0,
    ep: -1,
    halfmove: 0,
    fullmove: 1,
    lastDaa: nowDaa,
    whiteLeft: state.whiteLeft,
    blackLeft: state.blackLeft,
    whiteKey: state.whiteKey,
    blackKey: joinerKey,
    feeKey: state.blackKey,
    stakeSompi: state.stakeSompi,
    round: state.round,
    phase: PHASE.COLOR,
  });
}

export function revealLiveState(pending, secret, nowDaa, treasuryKey) {
  if (pending.phase !== PHASE.COLOR) throw new Error('colors are revealed from the pending lock');
  const secretBytes = secret instanceof Uint8Array ? secret : new Uint8Array(secret);
  if (secretBytes.length !== 32) throw new Error('color secret must be 32 bytes');
  const commit = colorCommit(secretBytes);
  if (!keyEq(commit, pending.feeKey)) throw new Error('color secret does not match this table');
  const nonce = pending.board;
  const bit = colorBit(secretBytes, nonce);
  const host = pending.whiteKey;
  const joiner = pending.blackKey;
  const whiteKey = bit === 0 ? host : joiner;
  const blackKey = bit === 0 ? joiner : host;
  const fee = treasuryKey instanceof Uint8Array && treasuryKey.length === 32 ? treasuryKey : pending.feeKey;
  const partial = fenToPartial(START_FEN_STD);
  return encodeState({
    ...partial,
    lastDaa: nowDaa,
    whiteLeft: pending.whiteLeft,
    blackLeft: pending.blackLeft,
    whiteKey,
    blackKey,
    feeKey: fee,
    stakeSompi: pending.stakeSompi,
    round: pending.round,
    phase: PHASE.LIVE,
  });
}

export function joinLiveState(seeking, joinerKey, nowDaa, opts = {}) {
  const secret = opts.secret || Uint8Array.from({ length: 32 }, (_, i) => i + 7);
  const nonce = opts.nonce || Uint8Array.from({ length: 32 }, (_, i) => 50 + i);
  const pending = decodeState(pendingJoinState(seeking, joinerKey, nonce, nowDaa));
  return revealLiveState(pending, secret, nowDaa, opts.treasuryKey || seeking.feeKey);
}

/** @deprecated tests should use joinLiveState; kept as an alias. */
export function joinState(seeking, blackKey, nowDaa) {
  return joinLiveState(seeking, blackKey, nowDaa);
}

export function keyEq(a, b) {
  if (!a || !b || a.length !== b.length) return false;
  let same = 0;
  for (let i = 0; i < a.length; i += 1) same |= a[i] ^ b[i];
  return same === 0;
}

export function pgnFromMoves(moves) {
  const game = new Chess();
  for (const row of moves || []) {
    const san = typeof row === 'string' ? row : row.san;
    if (san) game.move(san);
  }
  return game.pgn();
}
