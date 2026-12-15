import { describe, expect, it } from 'vitest';
import { schnorr } from '@noble/curves/secp256k1';
import { bytesToHex } from '../redeemer/covenantRedeemer.js';
import {
  encodeState, decodeState, applyLegalMove, parseCastling, PHASE, START_FEN,
} from '../chessPacked.js';
import { redeemChess, p2shAddress, redeemAfterMove } from '../chessMachine.js';
import { OPENING_E4_NEXT_LOCK, OPENING_E4_LINE } from '../chessOpeningHop.js';
import { rowAfterSignedPly } from '../chessPageSpend.js';

function key(fill) {
  const raw = new Uint8Array(32);
  raw[31] = fill;
  return { secret: raw, xonly: schnorr.getPublicKey(raw) };
}

function openingState() {
  const white = key(7);
  const black = key(8);
  const fee = key(9);
  return encodeState({
    turn: 'w',
    castling: parseCastling('KQkq'),
    phase: PHASE.LIVE,
    lastDaa: 571000000n,
    whiteLeft: 18000,
    blackLeft: 18000,
    whiteKey: white.xonly,
    blackKey: black.xonly,
    feeKey: fee.xonly,
    stakeSompi: 100_000_000n,
  });
}

describe('opening chess hop', () => {
  it('shows the proved e4 address and refuses an illegal ply', () => {
    const state = openingState();
    expect(() => applyLegalMove(decodeState(state), 'e2e5', 571000020n)).toThrow('that ply is not legal in this position');
    const applied = applyLegalMove(decodeState(state), 'e2e4', 571000020n);
    expect(applied.move.san).toBe('e4');
    expect(p2shAddress(redeemChess(applied.state))).toBe(OPENING_E4_NEXT_LOCK);
    expect(OPENING_E4_LINE).toContain(OPENING_E4_NEXT_LOCK);
    expect(OPENING_E4_LINE).toContain('This page does not send KAS');
    expect(OPENING_E4_LINE).toContain('not on Kaspa');
    expect(OPENING_E4_LINE).not.toContain('\u2014');
    expect(OPENING_E4_LINE).not.toContain('\u2013');
  });

  it('keeps a signed ply as the next lock and builds the following ply on it', () => {
    const state = openingState();
    const first = redeemAfterMove(state, 'e2e4', 571000020n);
    const row = rowAfterSignedPly({
      fen: START_FEN,
      moves: [],
      status: 'live',
      hostTx: 'ab'.repeat(32),
    }, {
      applied: first.applied,
      address: first.address,
      redeem: first.redeem,
      scriptHex: first.scriptHex,
      state: first.applied.state,
    }, { from: 'e2', to: 'e4' });
    expect(row.fen.split(' ')[0]).toBe('rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR');
    expect(row.nextLock).toBe(first.address);
    expect(row.nextLock).toBe(OPENING_E4_NEXT_LOCK);
    expect(row.redeemHex).toBe(bytesToHex(first.redeem));
    expect(row.scriptHex).toBe(first.scriptHex);
    expect(row.hostP2sh).toBe(first.address);
    expect(row.localPly).toBe(true);
    expect(row.moves[0].san).toBe('e4');
    const second = redeemAfterMove(first.applied.state, 'e7e5', 571000040n);
    expect(second.address).not.toBe(first.address);
    const next = rowAfterSignedPly(row, {
      applied: second.applied,
      address: second.address,
      redeem: second.redeem,
      scriptHex: second.scriptHex,
      state: second.applied.state,
    }, { from: 'e7', to: 'e5' });
    expect(next.fen.split(' ')[0]).toBe('rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR');
    expect(next.nextLock).toBe(second.address);
    expect(next.redeemHex).toBe(bytesToHex(second.redeem));
    expect(next.moves).toHaveLength(2);
  });
});
