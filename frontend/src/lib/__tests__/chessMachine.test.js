import { describe, expect, it } from 'vitest';
import {
  redeemChess, decodeChessRedeem, redeemSeeking, redeemJoined, redeemRevealed, redeemAfterMove,
  p2shAddress, p2shScriptHex, hopSpkWrap, redeemSize, winnerSompi, feeSompi, BRANCH, CHESS_FEE_KEY,
  CHESS_CODE, CODE_LEN,
} from '../chessMachine.js';
import { startSeekingState, decodeState, CLOCK_DAA, PHASE, colorCommit } from '../chessPacked.js';

const KEY_W = Uint8Array.from({ length: 32 }, (_, i) => i + 1);
const KEY_B = Uint8Array.from({ length: 32 }, (_, i) => 80 + i);
const KEY_F = Uint8Array.from({ length: 32 }, (_, i) => 160 + (i % 16));
const SECRET = Uint8Array.from({ length: 32 }, (_, i) => 3 + i);
const NONCE = Uint8Array.from({ length: 32 }, (_, i) => 90 + i);

describe('chess machine redeem', () => {
  it('seeks, joins, reveals colors, and hops under the 10k-byte standard size', () => {
    const opened = redeemSeeking({
      whiteKey: KEY_W, feeKey: KEY_F, stakeSompi: 100000000n, nowDaa: 571000000,
      colorCommit: colorCommit(SECRET),
    });
    expect(opened.address.startsWith('kaspa:p')).toBe(true);
    expect(p2shScriptHex(opened.redeem)).toMatch(/^aa20[0-9a-f]{64}87$/);
    expect(redeemSize(opened.redeem)).toBeLessThan(10000);
    const decoded = decodeChessRedeem(opened.redeem);
    expect(decoded.state.phase).toBe(PHASE.SEEKING);
    expect(decoded.state.whiteLeft).toBe(CLOCK_DAA);

    const joined = redeemJoined(opened.state, KEY_B, NONCE, 571000010);
    expect(joined.address).not.toBe(opened.address);
    expect(decodeState(joined.state).phase).toBe(PHASE.COLOR);
    expect(decodeState(joined.state).blackKey).toEqual(KEY_B);

    const revealed = redeemRevealed(joined.state, SECRET, 571000012, KEY_F);
    expect(revealed.address).not.toBe(joined.address);
    expect(decodeState(revealed.state).phase).toBe(PHASE.LIVE);
    expect([0, 1]).toContain(revealed.bit);

    const moved = redeemAfterMove(revealed.state, 'e2e4', 571000020);
    expect(moved.address).not.toBe(revealed.address);
    expect(moved.applied.move.san).toBe('e4');
    expect(redeemSize(moved.redeem)).toBeLessThan(10000);
    expect(winnerSompi(100000000n) + feeSompi(100000000n)).toBe(200000000n);
  });

  it('keeps branch numbers stable for the spend planner', () => {
    expect(BRANCH.MOVE).toBe(1);
    expect(BRANCH.RESIGN).toBe(2);
    expect(BRANCH.DRAW).toBe(3);
    expect(BRANCH.TIMEOUT).toBe(4);
    expect(BRANCH.JOIN).toBe(5);
    expect(BRANCH.REFUND).toBe(6);
    expect(BRANCH.REVEAL).toBe(7);
    expect(CHESS_FEE_KEY.length).toBe(32);
  });

  it('hashes the next lock the same way the hop script concatenates it', () => {
    const opened = redeemSeeking({
      whiteKey: KEY_W, feeKey: KEY_F, stakeSompi: 20000000n, nowDaa: 571000000,
      colorCommit: colorCommit(SECRET),
    });
    expect(CHESS_CODE.length).toBe(CODE_LEN);
    expect(CHESS_CODE.includes(0x95)).toBe(true);
    expect(CHESS_CODE.includes(0x94)).toBe(true);
    expect(CHESS_CODE.includes(0x9b)).toBe(true);
    expect(CHESS_CODE.includes(0xb0)).toBe(true);
    expect(CHESS_CODE.includes(0x6d)).toBe(true);
    expect(CHESS_CODE.includes(0xad)).toBe(true);
    const redeem = opened.redeem;
    expect(redeem[0]).toBe(0x4c);
    expect(redeem[1]).toBe(160);
    expect(Array.from(redeem.slice(2, 162))).toEqual(Array.from(opened.state));
    expect(redeem[162]).toBe(0x4d);
    expect(redeem[163]).toBe(0x00);
    expect(redeem[164]).toBe(0x04);
    expect(redeem.slice(165, 165 + CODE_LEN)).toEqual(CHESS_CODE);
    expect(redeem.slice(165 + CODE_LEN)).toEqual(CHESS_CODE);
    expect(redeem.length).toBe(165 + CODE_LEN + CODE_LEN);
    const wrap = hopSpkWrap(redeem);
    expect(wrap[0]).toBe(0x00);
    expect(wrap[1]).toBe(0x00);
    expect(p2shScriptHex(redeem)).toBe(`aa20${[...wrap.slice(4, 36)].map((b) => b.toString(16).padStart(2, '0')).join('')}87`);
  });
});
