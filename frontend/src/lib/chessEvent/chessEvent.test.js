import { describe, expect, it } from 'vitest';
import {
  applyUci,
  newGame,
  outcomeOf,
  parseUci,
  WINNER_BLACK,
  WINNER_DRAW,
  WINNER_WHITE,
} from './engine.js';
import { appendPly, emptyLog, verifyHashChain } from './log.js';
import { replay } from './guest.js';
import { inspectRedeem, redeemZkChessEvent } from './script.js';
import { buildWinnerClaim, ClaimRefused } from './claim.js';

const P1 = '11'.repeat(32);
const P2 = '22'.repeat(32);
const WHITE = 'kaspa:qwhite';
const BLACK = 'kaspa:qblack';
const POT = 'ab'.repeat(32);

function signedLog(ucis, opts = {}) {
  let log = emptyLog(opts.potId || POT);
  const white = opts.white || WHITE;
  const black = opts.black || BLACK;
  const clock = opts.initialClockMs || 0;
  const inc = opts.incrementMs || 0;
  let w = clock;
  let b = clock;
  ucis.forEach((uci, i) => {
    const side = i % 2 === 0 ? 'w' : 'b';
    const elapsed = (opts.elapsed && opts.elapsed[i]) || 0;
    let remaining = 0;
    if (clock) {
      const cur = side === 'w' ? w : b;
      remaining = cur - elapsed + inc;
      if (side === 'w') w = remaining;
      else b = remaining;
    }
    log = appendPly(log, {
      uci,
      remainingClockMs: remaining,
      elapsedMs: elapsed,
      signature: `sig-${i}`,
      signerAddress: side === 'w' ? white : black,
    });
  });
  return log;
}

function matchOf(extra = {}) {
  return {
    potId: POT,
    p1: P1,
    p2: P2,
    white: WHITE,
    black: BLACK,
    whiteKey: P1,
    blackKey: P2,
    stakeSompi: 100_000_000,
    initialClockMs: 0,
    incrementMs: 0,
    network: 'mainnet',
    ...extra,
  };
}

describe('FIDE engine', () => {
  it('parses UCI including underpromotion', () => {
    expect(parseUci('e7e8n')).toEqual({ from: 'e7', to: 'e8', promotion: 'n' });
  });

  it("Fool's mate: Black wins, White never mates", () => {
    const g = newGame();
    for (const u of ['f2f3', 'e7e5', 'g2g4', 'd8h4']) applyUci(g, u);
    const out = outcomeOf(g);
    expect(out.terminal).toBe(true);
    expect(out.winner).toBe(WINNER_BLACK);
    expect(out.reason).toBe('checkmate');
  });

  it("Scholar's mate: White wins", () => {
    const g = newGame();
    for (const u of ['e2e4', 'e7e5', 'f1c4', 'b8c6', 'd1h5', 'g8f6', 'h5f7']) applyUci(g, u);
    const out = outcomeOf(g);
    expect(out.winner).toBe(WINNER_WHITE);
    expect(out.reason).toBe('checkmate');
  });

  it('illegal move never enters the position', () => {
    const g = newGame();
    expect(() => applyUci(g, 'e1e3')).toThrow(/illegal/);
    expect(g.fen().startsWith('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w')).toBe(true);
  });

  it('stalemate is a draw', () => {
    const g = newGame('7k/5Q2/6K1/8/8/8/8/8 b - - 0 1');
    const out = outcomeOf(g);
    expect(out.winner).toBe(WINNER_DRAW);
    expect(out.reason).toBe('stalemate');
  });

  it('insufficient material is a draw', () => {
    const g = newGame('8/8/8/8/8/8/4k3/4K3 w - - 0 1');
    const out = outcomeOf(g);
    expect(out.winner).toBe(WINNER_DRAW);
    expect(out.reason).toBe('insufficient');
  });
});

describe('signed log + guest', () => {
  it('hash chain binds every ply', () => {
    const log = signedLog(['f2f3', 'e7e5']);
    expect(verifyHashChain(log)).toBe(true);
    log.plies[1].uci = 'e7e6';
    expect(() => verifyHashChain(log)).toThrow(/hash/);
  });

  it("Fool's mate: guest names Black; White is not the winner", () => {
    const log = signedLog(['f2f3', 'e7e5', 'g2g4', 'd8h4']);
    const r = replay({ log, whiteAddr: WHITE, blackAddr: BLACK, potId: POT, initialClockMs: 0, p1: P1, p2: P2, stakeSompi: 1 });
    expect(r.winner).toBe(WINNER_BLACK);
    expect(r.reason).toBe('checkmate');
    expect(r.publicInputs.pot_id).toBe(POT);
  });

  it("Scholar's mate: guest names White", () => {
    const log = signedLog(['e2e4', 'e7e5', 'f1c4', 'b8c6', 'd1h5', 'g8f6', 'h5f7']);
    const r = replay({ log, whiteAddr: WHITE, blackAddr: BLACK, potId: POT, initialClockMs: 0 });
    expect(r.winner).toBe(WINNER_WHITE);
  });

  it('illegal ply produces no proof', () => {
    const log = signedLog(['e1e3']);
    expect(() => replay({ log, whiteAddr: WHITE, blackAddr: BLACK, potId: POT, initialClockMs: 0 })).toThrow(/illegal/);
  });

  it('resign: one signed ply, opponent wins', () => {
    const log = signedLog(['resign']);
    const r = replay({ log, whiteAddr: WHITE, blackAddr: BLACK, potId: POT, initialClockMs: 0 });
    expect(r.winner).toBe(WINNER_BLACK);
    expect(r.reason).toBe('resign');
  });

  it('flag: waiting side wins; mover did nothing legal', () => {
    const log = signedLog(['e2e4'], { initialClockMs: 1000, elapsed: [1001] });
    const r = replay({
      log, whiteAddr: WHITE, blackAddr: BLACK, potId: POT, initialClockMs: 1000, incrementMs: 0,
    });
    expect(r.winner).toBe(WINNER_BLACK);
    expect(r.reason).toBe('flag');
  });

  it('flag ply is signed by the waiting player', () => {
    let log = emptyLog(POT);
    log = appendPly(log, {
      uci: 'flag', remainingClockMs: 0, elapsedMs: 5000, signature: 'sig-w', signerAddress: BLACK,
    });
    const r = replay({
      log, whiteAddr: WHITE, blackAddr: BLACK, potId: POT, initialClockMs: 1000, incrementMs: 0,
    });
    expect(r.winner).toBe(WINNER_BLACK);
    expect(r.reason).toBe('flag');
  });

  it('wrong match id is rejected', () => {
    const log = signedLog(['e2e4', 'e7e5']);
    expect(() => replay({ log, whiteAddr: WHITE, blackAddr: BLACK, potId: 'cd'.repeat(32), initialClockMs: 0 }))
      .toThrow(/match id/);
  });

  it('unfinished game produces no proof', () => {
    const log = signedLog(['e2e4', 'e7e5']);
    expect(() => replay({ log, whiteAddr: WHITE, blackAddr: BLACK, potId: POT, initialClockMs: 0 }))
      .toThrow(/unfinished/);
  });
});

describe('redeem', () => {
  it('win branch has no CheckSig (loser key is not required) and is unsatisfiable without Groth16', () => {
    const redeem = redeemZkChessEvent({
      matchId: POT, p1: P1, p2: P2, stakeSompi: 100_000_000, minSequence: 43200, feeSompi: 0,
    });
    const info = inspectRedeem(redeem);
    expect(info.winnerHasCheckSig).toBe(false);
    expect(info.winnerUnsatisfiable).toBe(true);
    expect(info.timeoutHasCsv).toBe(true);
    expect(info.hex.includes('ac')).toBe(true); // timeout CheckSigs only
  });
});

describe('claim fail-closed', () => {
  it("Fool's mate: Black may request claim; it stays unsigned without Groth16", () => {
    const log = signedLog(['f2f3', 'e7e5', 'g2g4', 'd8h4']);
    const match = matchOf();
    expect(() => buildWinnerClaim({ match, log, proof: null, callerAddr: WHITE }))
      .toThrow(ClaimRefused);
    expect(() => buildWinnerClaim({ match, log, proof: null, callerAddr: BLACK }))
      .toThrow(/unsigned|Groth16/i);
  });

  it('the other player cannot claim a win', () => {
    const log = signedLog(['f2f3', 'e7e5', 'g2g4', 'd8h4']);
    expect(() => buildWinnerClaim({ match: matchOf(), log, proof: { groth16: true, verified: true, publicInputs: { pot_id: POT, winner_code: WINNER_BLACK } }, callerAddr: WHITE }))
      .toThrow(/only to the winner/i);
  });

  it('a dummy verified flag does not unlock the win', () => {
    const log = signedLog(['e2e4', 'e7e5', 'f1c4', 'b8c6', 'd1h5', 'g8f6', 'h5f7']);
    expect(() => buildWinnerClaim({
      match: matchOf(),
      log,
      proof: { groth16: true, verified: true, publicInputs: { pot_id: POT, winner_code: WINNER_WHITE } },
      callerAddr: WHITE,
    })).toThrow(/constructed|dummy|unsigned/i);
    expect(() => buildWinnerClaim({
      match: matchOf(),
      log,
      proof: { groth16: '00', verified: true, publicInputs: { pot_id: POT, winner_code: WINNER_WHITE } },
      callerAddr: WHITE,
    })).toThrow(/constructed|dummy/i);
  });

  it('proof for the wrong match is rejected even if groth16 is present', () => {
    const log = signedLog(['e2e4', 'e7e5', 'f1c4', 'b8c6', 'd1h5', 'g8f6', 'h5f7']);
    expect(() => buildWinnerClaim({
      match: matchOf(),
      log,
      proof: { groth16: true, verified: true, publicInputs: { pot_id: '00'.repeat(32), winner_code: WINNER_WHITE } },
      callerAddr: WHITE,
    })).toThrow(/wrong match/i);
  });
});
