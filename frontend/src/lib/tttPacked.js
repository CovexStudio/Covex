// Packed tic-tac-toe for a hoppable Kaspa P2SH.
// The JS packer is the rules engine. Kaspa checks keys, clocks, amounts, and the hop wrap.

export const DAA_PER_SEC = 10;
export const CLOCK_SECONDS = 10 * 60;
export const CLOCK_DAA = CLOCK_SECONDS * DAA_PER_SEC; // 6000 DAA = 10 minutes at 10 BPS
export const FEE_BPS = 200;
export const STATE_LEN = 96;
export const MIN_STAKE_KAS = 1;

export const PHASE = Object.freeze({
  HOUSE: 0,
  SEEKING: 1,
  LIVE: 2,
});

export const BRANCH = Object.freeze({
  HOP: 1,
  CLAIM: 0,
});

export const CELL = Object.freeze({ EMPTY: 0, X: 1, O: 2 });

const WINS = Object.freeze([
  [0, 1, 2], [3, 4, 5], [6, 7, 8],
  [0, 3, 6], [1, 4, 7], [2, 5, 8],
  [0, 4, 8], [2, 4, 6],
]);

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
function ru32(b, i) {
  return (b[i] | (b[i + 1] << 8) | (b[i + 2] << 16) | (b[i + 3] << 24)) >>> 0;
}
function ru64(b, i) {
  let v = 0n;
  for (let k = 0; k < 8; k += 1) v |= BigInt(b[i + k]) << (8n * BigInt(k));
  return v;
}

export function emptyKey() {
  return new Uint8Array(32);
}

export function keyEq(a, b) {
  const x = a instanceof Uint8Array ? a : new Uint8Array(a || []);
  const y = b instanceof Uint8Array ? b : new Uint8Array(b || []);
  if (x.length !== 32 || y.length !== 32) return false;
  for (let i = 0; i < 32; i += 1) if (x[i] !== y[i]) return false;
  return true;
}

export function emptyBoard() {
  return [0, 0, 0, 0, 0, 0, 0, 0, 0];
}

export function packBoard(cells) {
  const out = new Uint8Array(3);
  for (let i = 0; i < 9; i += 1) {
    const v = Number(cells[i] || 0) & 3;
    const bit = i * 2;
    const byte = bit >> 3;
    const shift = bit & 7;
    out[byte] |= v << shift;
  }
  return out;
}

export function unpackBoard(bytes) {
  const cells = emptyBoard();
  for (let i = 0; i < 9; i += 1) {
    const bit = i * 2;
    const byte = bit >> 3;
    const shift = bit & 7;
    cells[i] = (bytes[byte] >> shift) & 3;
  }
  return cells;
}

export function winnerOf(cells) {
  for (const [a, b, c] of WINS) {
    const v = cells[a];
    if (v && v === cells[b] && v === cells[c]) return v;
  }
  return 0;
}

export function boardFull(cells) {
  return cells.every((v) => v === CELL.X || v === CELL.O);
}

export function feeSompi(stakeSompi) {
  const total = BigInt(stakeSompi) * 2n;
  return (total * BigInt(FEE_BPS)) / 10000n;
}

export function winnerSompi(stakeSompi) {
  return BigInt(stakeSompi) * 2n - feeSompi(stakeSompi);
}

export function drawShareSompi(stakeSompi) {
  return (BigInt(stakeSompi) * 2n - feeSompi(stakeSompi)) / 2n;
}

export function liveAmount(state) {
  return BigInt(state.rakeSompi) + BigInt(state.stakeSompi) * 2n;
}

export function seekingAmount(state) {
  return BigInt(state.rakeSompi) + BigInt(state.stakeSompi);
}

export function houseAmount(state) {
  return BigInt(state.rakeSompi);
}

export function encodeState(state) {
  const out = new Uint8Array(STATE_LEN);
  out.set(packBoard(state.board || emptyBoard()), 0);
  out[3] = ((Number(state.turn === 'o' ? 1 : 0) & 1) << 4) | (Number(state.phase) & 0x0f);
  out.set(u32(state.lastDaa || 0), 4);
  out.set(u32(state.xLeft || 0), 8);
  out.set(u32(state.oLeft || 0), 12);
  out.set(state.xKey instanceof Uint8Array ? state.xKey : emptyKey(), 16);
  out.set(state.oKey instanceof Uint8Array ? state.oKey : emptyKey(), 48);
  out.set(u64(state.stakeSompi || 0n), 80);
  out.set(u64(state.rakeSompi || 0n), 88);
  return out;
}

export function decodeState(bytes) {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || []);
  if (b.length !== STATE_LEN) throw new Error('ttt state must be 96 bytes');
  const meta = b[3];
  return {
    board: unpackBoard(b),
    turn: (meta >> 4) & 1 ? 'o' : 'x',
    phase: meta & 0x0f,
    lastDaa: ru32(b, 4),
    xLeft: ru32(b, 8),
    oLeft: ru32(b, 12),
    xKey: b.slice(16, 48),
    oKey: b.slice(48, 80),
    stakeSompi: ru64(b, 80),
    rakeSompi: ru64(b, 88),
  };
}

export function startSeekingState({ xKey, stakeSompi, nowDaa, rakeSompi = 0n }) {
  return encodeState({
    board: emptyBoard(),
    turn: 'x',
    phase: PHASE.SEEKING,
    lastDaa: nowDaa || 0,
    xLeft: CLOCK_DAA,
    oLeft: CLOCK_DAA,
    xKey,
    oKey: emptyKey(),
    stakeSompi,
    rakeSompi,
  });
}

export function startHouseState({ stakeSompi, rakeSompi, nowDaa }) {
  return encodeState({
    board: emptyBoard(),
    turn: 'x',
    phase: PHASE.HOUSE,
    lastDaa: nowDaa || 0,
    xLeft: CLOCK_DAA,
    oLeft: CLOCK_DAA,
    xKey: emptyKey(),
    oKey: emptyKey(),
    stakeSompi,
    rakeSompi,
  });
}

export function joinLiveState(state, oKey, nowDaa) {
  if (state.phase !== PHASE.SEEKING) throw new Error('join needs a seeking table');
  if (keyEq(state.xKey, emptyKey())) throw new Error('host has not seated');
  return encodeState({
    ...state,
    oKey,
    turn: 'x',
    phase: PHASE.LIVE,
    lastDaa: nowDaa,
    xLeft: CLOCK_DAA,
    oLeft: CLOCK_DAA,
    board: emptyBoard(),
  });
}

export function seatHouseState(state, xKey, nowDaa) {
  if (state.phase !== PHASE.HOUSE) throw new Error('open-next needs the house coin');
  return encodeState({
    ...state,
    phase: PHASE.SEEKING,
    xKey,
    oKey: emptyKey(),
    turn: 'x',
    lastDaa: nowDaa,
    xLeft: CLOCK_DAA,
    oLeft: CLOCK_DAA,
    board: emptyBoard(),
  });
}

export function clocksAfterMove(state, nowDaa) {
  const now = BigInt(nowDaa);
  const last = BigInt(state.lastDaa);
  const used = now > last ? Number(now - last) : 0;
  const xLeft = state.turn === 'x' ? Math.max(0, state.xLeft - used) : state.xLeft;
  const oLeft = state.turn === 'o' ? Math.max(0, state.oLeft - used) : state.oLeft;
  return { xLeft, oLeft, used };
}

export function timeoutExpired(state, nowDaa) {
  const { xLeft, oLeft } = clocksAfterMove(state, nowDaa);
  return state.turn === 'x' ? xLeft <= 0 : oLeft <= 0;
}

export function toMoveKey(state) {
  return state.turn === 'x' ? state.xKey : state.oKey;
}

export function waitingKey(state) {
  return state.turn === 'x' ? state.oKey : state.xKey;
}

export function deadlineDaa(state) {
  const left = state.turn === 'x' ? state.xLeft : state.oLeft;
  return BigInt(state.lastDaa) + BigInt(left);
}

export function legalCells(state) {
  if (state.phase !== PHASE.LIVE) return [];
  if (winnerOf(state.board) || boardFull(state.board)) return [];
  return state.board.map((v, i) => (v === 0 ? i : -1)).filter((i) => i >= 0);
}

export function positionOutcome(state) {
  if (!state || state.phase !== PHASE.LIVE) return { kind: 'play' };
  const win = winnerOf(state.board);
  if (win === CELL.X) return { kind: 'win', winner: 'x' };
  if (win === CELL.O) return { kind: 'win', winner: 'o' };
  if (boardFull(state.board)) return { kind: 'draw' };
  return { kind: 'play' };
}

export function applyLegalMove(state, cell, nowDaa) {
  const i = Number(cell);
  if (!Number.isInteger(i) || i < 0 || i > 8) throw new Error('pick a square 0-8');
  if (state.phase !== PHASE.LIVE) throw new Error('the table is not live');
  if (state.board[i]) throw new Error('that square is taken');
  const clocks = clocksAfterMove(state, nowDaa);
  if (state.turn === 'x' && clocks.xLeft <= 0) throw new Error('X flagged before this mark');
  if (state.turn === 'o' && clocks.oLeft <= 0) throw new Error('O flagged before this mark');
  const mark = state.turn === 'x' ? CELL.X : CELL.O;
  const board = state.board.slice();
  board[i] = mark;
  const win = winnerOf(board);
  const full = boardFull(board);
  let xLeft = clocks.xLeft;
  let oLeft = clocks.oLeft;
  if (win === CELL.X) oLeft = 0;
  if (win === CELL.O) xLeft = 0;
  return {
    state: encodeState({
      ...state,
      board,
      turn: state.turn === 'x' ? 'o' : 'x',
      lastDaa: nowDaa,
      xLeft,
      oLeft,
      phase: PHASE.LIVE,
    }),
    cell: i,
    mark,
    over: Boolean(win) || full,
    winner: win === CELL.X ? 'x' : (win === CELL.O ? 'o' : (full ? 'draw' : null)),
  };
}

export function houseAfterClaim(state, nowDaa) {
  const fee = feeSompi(state.stakeSompi);
  return startHouseState({
    stakeSompi: state.stakeSompi,
    rakeSompi: BigInt(state.rakeSompi) + fee,
    nowDaa,
  });
}
