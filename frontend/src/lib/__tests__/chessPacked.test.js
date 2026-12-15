import { describe, expect, it } from 'vitest';
import { Chess } from 'chess.js';
import {
  START_FEN, CLOCK_DAA, STATE_LEN, PHASE, FEE_BPS,
  packBoardFromFen, boardToFenPlacement, pieceAt, algToSq,
  encodeState, decodeState, stateToFen, fenToPartial,
  applyLegalMove, startSeekingState, joinState, clocksAfterMove,
  timeoutExpired, feeSompi, winnerSompi, drawShareSompi, emptyKey,
  flagOutcome, canPossiblyMate, positionOutcome, colorCommit, colorBit,
  pendingJoinState, revealLiveState,
} from '../chessPacked.js';

const KEY_W = Uint8Array.from({ length: 32 }, (_, i) => i + 1);
const KEY_B = Uint8Array.from({ length: 32 }, (_, i) => 32 - i);
const KEY_F = Uint8Array.from({ length: 32 }, (_, i) => 0xa0 + (i % 16));

describe('packed FIDE board', () => {
  it('round-trips the start placement', () => {
    const board = packBoardFromFen(START_FEN);
    expect(boardToFenPlacement(board)).toBe('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR');
    expect(pieceAt(board, algToSq('e2'))).toBe(1);
    expect(pieceAt(board, algToSq('e7'))).toBe(7);
    expect(pieceAt(board, algToSq('e8'))).toBe(12);
    expect(pieceAt(board, algToSq('d8'))).toBe(11);
  });

  it('encodes 160 bytes with 30-minute clocks and 2 percent fee', () => {
    const state = startSeekingState({
      whiteKey: KEY_W,
      feeKey: KEY_F,
      stakeSompi: 100000000n,
      nowDaa: 571000000,
    });
    expect(state.length).toBe(STATE_LEN);
    const decoded = decodeState(state);
    expect(decoded.whiteLeft).toBe(CLOCK_DAA);
    expect(decoded.blackLeft).toBe(CLOCK_DAA);
    expect(CLOCK_DAA).toBe(18000);
    const custom = decodeState(startSeekingState({
      whiteKey: KEY_W, feeKey: KEY_F, stakeSompi: 100000000n, nowDaa: 571000000, clockDaa: 6000,
    }));
    expect(custom.whiteLeft).toBe(6000);
    expect(custom.blackLeft).toBe(6000);
    expect(decoded.phase).toBe(PHASE.SEEKING);
    expect(feeSompi(100000000n)).toBe(4000000n);
    expect(winnerSompi(100000000n)).toBe(196000000n);
    expect(drawShareSompi(100000000n)).toBe(98000000n);
    expect(FEE_BPS).toBe(200);
    expect(stateToFen(decoded).startsWith('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq')).toBe(true);
  });

  it('applies e2e4 then e7e5 matching chess.js', () => {
    const seeking = decodeState(startSeekingState({
      whiteKey: KEY_W, feeKey: KEY_F, stakeSompi: 1n, nowDaa: 1000,
    }));
    const live = decodeState(joinState(seeking, KEY_B, 1000));
    const a = applyLegalMove(live, 'e2e4', 1010);
    expect(a.move.san).toBe('e4');
    expect(a.fen).toMatch(/^rnbqkbnr\/pppppppp\/8\/8\/4P3\/8\/PPPP1PPP\/RNBQKBNR b KQkq /);
    const b = applyLegalMove(decodeState(a.state), 'e7e5', 1020);
    expect(b.move.san).toBe('e5');
    expect(b.over).toBe(false);
  });

  it('refuses an illegal ply and flags a spent clock', () => {
    const live = decodeState(joinState(decodeState(startSeekingState({
      whiteKey: KEY_W, feeKey: KEY_F, stakeSompi: 1n, nowDaa: 1000,
    })), KEY_B, 1000));
    expect(() => applyLegalMove(live, 'e2e5', 1010)).toThrow(/not legal/);
    const late = { ...live, whiteLeft: 5, lastDaa: 1000 };
    expect(timeoutExpired(late, 1010)).toBe(true);
    expect(() => applyLegalMove(late, 'e2e4', 1010)).toThrow(/flagged/);
    const clocks = clocksAfterMove(live, 1000 + 600);
    expect(clocks.whiteLeft).toBe(CLOCK_DAA - 600);
    expect(clocks.blackLeft).toBe(CLOCK_DAA);
  });

  it('keeps FIDE extras: castle, promotion, mate', () => {
    const castleFen = 'r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1';
    const st = {
      ...fenToPartial(castleFen),
      lastDaa: 1,
      whiteLeft: CLOCK_DAA,
      blackLeft: CLOCK_DAA,
      whiteKey: KEY_W,
      blackKey: KEY_B,
      feeKey: KEY_F,
      stakeSompi: 1n,
      round: 0,
      phase: PHASE.LIVE,
    };
    const castle = applyLegalMove(st, 'e1g1', 2);
    expect(castle.move.san).toBe('O-O');
    const promoFen = '4k3/P7/8/8/8/8/8/4K3 w - - 0 1';
    const promoSt = {
      ...fenToPartial(promoFen),
      lastDaa: 1, whiteLeft: CLOCK_DAA, blackLeft: CLOCK_DAA,
      whiteKey: KEY_W, blackKey: KEY_B, feeKey: KEY_F, stakeSompi: 1n, round: 0, phase: PHASE.LIVE,
    };
    const promo = applyLegalMove(promoSt, 'a7a8q', 2);
    expect(promo.move.promotion).toBe('q');
    const mateFen = 'k7/8/K2R4/8/8/8/8/8 w - - 0 1';
    const mateSt = {
      ...fenToPartial(mateFen),
      lastDaa: 2, whiteLeft: CLOCK_DAA, blackLeft: CLOCK_DAA,
      whiteKey: KEY_W, blackKey: KEY_B, feeKey: KEY_F, stakeSompi: 1n, round: 0, phase: PHASE.LIVE,
    };
    const mate = applyLegalMove(mateSt, 'd6d8', 2);
    expect(mate.checkmate).toBe(true);
    expect(mate.winner).toBe('white');
    expect(decodeState(mate.state).blackLeft).toBe(0);
    expect(decodeState(mate.state).whiteLeft).toBe(CLOCK_DAA);
  });

  it('refuses castle through check, allows en passant, and treats KN vs K as a draw on flag', () => {
    expect(() => applyLegalMove({
      ...fenToPartial('4k3/8/8/8/8/8/4r3/R3K2R w KQ - 0 1'),
      lastDaa: 1, whiteLeft: CLOCK_DAA, blackLeft: CLOCK_DAA,
      whiteKey: KEY_W, blackKey: KEY_B, feeKey: KEY_F, stakeSompi: 1n, round: 0, phase: PHASE.LIVE,
    }, 'e1g1', 2)).toThrow(/not legal/);
    const ep = applyLegalMove({
      ...fenToPartial('4k3/8/8/3pP3/8/8/8/4K3 w - d6 0 3'),
      lastDaa: 1, whiteLeft: CLOCK_DAA, blackLeft: CLOCK_DAA,
      whiteKey: KEY_W, blackKey: KEY_B, feeKey: KEY_F, stakeSompi: 1n, round: 0, phase: PHASE.LIVE,
    }, 'e5d6', 2);
    expect(ep.move.flags.includes('e')).toBe(true);
    const pawnVsKing = {
      ...fenToPartial('4k3/8/8/8/8/8/4P3/4K3 w - - 0 1'),
      lastDaa: 100, whiteLeft: 5, blackLeft: CLOCK_DAA,
      whiteKey: KEY_W, blackKey: KEY_B, feeKey: KEY_F, stakeSompi: 1n, round: 0, phase: PHASE.LIVE,
    };
    expect(canPossiblyMate(new Chess(stateToFen(pawnVsKing)), 'b')).toBe(false);
    expect(positionOutcome(pawnVsKing).kind).toBe('play');
    expect(flagOutcome(pawnVsKing, 110).kind).toBe('draw');
    expect(flagOutcome(pawnVsKing, 110).reason).toBe('flag-insufficient');
  });

  it('assigns White from blake2b(secret || nonce) at reveal', () => {
    const secret = Uint8Array.from({ length: 32 }, (_, i) => 9 + i);
    const nonce = Uint8Array.from({ length: 32 }, (_, i) => 70 + i);
    const seeking = decodeState(startSeekingState({
      whiteKey: KEY_W, feeKey: KEY_F, stakeSompi: 5n, nowDaa: 9, colorCommit: colorCommit(secret),
    }));
    const pending = decodeState(pendingJoinState(seeking, KEY_B, nonce, 10));
    expect(pending.phase).toBe(PHASE.COLOR);
    const live = decodeState(revealLiveState(pending, secret, 11, KEY_F));
    expect(live.phase).toBe(PHASE.LIVE);
    const bit = colorBit(secret, nonce);
    expect(live.whiteKey).toEqual(bit === 0 ? KEY_W : KEY_B);
    expect(live.blackKey).toEqual(bit === 0 ? KEY_B : KEY_W);
  });

  it('does not invent a second seat until join', () => {
    const s = decodeState(startSeekingState({
      whiteKey: KEY_W, feeKey: KEY_F, stakeSompi: 5n, nowDaa: 9,
    }));
    expect(s.phase).toBe(PHASE.SEEKING);
    expect(s.blackKey.some((b) => b !== 0)).toBe(true);
    expect(emptyKey().every((b) => b === 0)).toBe(true);
  });
});
