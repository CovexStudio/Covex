import { describe, expect, it } from 'vitest';
import {
  STATE_LEN, FEE_BPS, CLOCK_DAA, PHASE, CELL,
  encodeState, decodeState, startSeekingState, joinLiveState,
  applyLegalMove, winnerOf, emptyBoard, feeSompi, winnerSompi,
} from '../tttPacked.js';
import { CODE_LEN, TTT_CODE_BYTES, redeemSeeking } from '../tttMachine.js';

describe('tic-tac-toe packed machine', () => {
  it('round-trips state and pays 98/2', () => {
    expect(STATE_LEN).toBe(96);
    expect(FEE_BPS).toBe(200);
    expect(CLOCK_DAA).toBe(6000);
    expect(feeSompi(100000000n)).toBe(4000000n);
    expect(winnerSompi(100000000n)).toBe(196000000n);
    const key = new Uint8Array(32); key[0] = 7;
    const packed = startSeekingState({ xKey: key, stakeSompi: 100000000n, nowDaa: 12 });
    expect(packed.length).toBe(STATE_LEN);
    const state = decodeState(packed);
    expect(state.phase).toBe(PHASE.SEEKING);
    expect(state.stakeSompi).toBe(100000000n);
    expect(decodeState(encodeState(state)).xKey[0]).toBe(7);
  });

  it('detects three in a row and refuses an occupied square', () => {
    expect(winnerOf([1, 1, 1, 0, 0, 0, 0, 0, 0])).toBe(CELL.X);
    expect(winnerOf([2, 0, 0, 2, 0, 0, 2, 0, 0])).toBe(CELL.O);
    expect(winnerOf(emptyBoard())).toBe(0);
    const x = new Uint8Array(32); x[0] = 1;
    const o = new Uint8Array(32); o[0] = 2;
    let live = decodeState(joinLiveState(decodeState(startSeekingState({
      xKey: x, stakeSompi: 100000000n, nowDaa: 1,
    })), o, 2));
    live = decodeState(applyLegalMove(live, 0, 3).state);
    live = decodeState(applyLegalMove(live, 3, 4).state);
    live = decodeState(applyLegalMove(live, 1, 5).state);
    live = decodeState(applyLegalMove(live, 4, 6).state);
    const win = applyLegalMove(live, 2, 7);
    expect(win.winner).toBe('x');
    expect(decodeState(win.state).oLeft).toBe(0);
    expect(() => applyLegalMove(decodeState(win.state), 0, 8)).toThrow(/taken|not live/i);
  });

  it('emits a hoppable redeem that fits the code window', () => {
    expect(TTT_CODE_BYTES.length).toBe(CODE_LEN);
    const key = new Uint8Array(32); key[31] = 9;
    const opened = redeemSeeking({ xKey: key, stakeSompi: 100000000n, nowDaa: 4 });
    expect(opened.address.startsWith('kaspa:p')).toBe(true);
    expect(opened.redeem.length).toBeGreaterThan(CODE_LEN);
  });
});
