import { describe, expect, it } from 'vitest';
import {
  MUX_STATE_BYTES,
  allowedRoutes,
  buildMuxFamily,
  decodeMuxState,
  encodeMuxState,
  muxLayoutHash,
  successorPlan,
} from './muxFamily.js';

const HASH = muxLayoutHash();

function family() {
  return buildMuxFamily({
    workers: [
      { id: 'mux', kind: 'mux', layoutHash: HASH },
      { id: 'pawn', kind: 'move', layoutHash: HASH },
      { id: 'line', kind: 'challenge', layoutHash: HASH },
    ],
    routes: [
      { action: 'resign', workerId: 'mux' },
      { action: 'pawn', workerId: 'pawn' },
      { action: 'line', workerId: 'line' },
    ],
  });
}

function board(status) {
  return encodeMuxState({
    version: 1,
    side: 0,
    status,
    piece: 1,
    from: 12,
    to: 28,
    line: 0,
    squares: new Uint8Array(64),
  });
}

describe('mux family', () => {
  it('attaches workers that share the layout and refuses a different one', () => {
    const built = family();
    expect(built.sites).toBe(1);
    expect(built.coins).toBe(1);
    expect(built.stateBytes).toBe(71);
    expect(MUX_STATE_BYTES).toBe(71);
    expect(built.layoutHash).toBe(HASH);
    expect(() => buildMuxFamily({
      workers: [{ id: 'pawn', kind: 'move', layoutHash: 'ab'.repeat(32) }],
      routes: [{ action: 'pawn', workerId: 'pawn' }],
    })).toThrow(/different state layout/);
  });

  it('offers a move while the coin is open, and a challenge while one is open', () => {
    const built = family();
    expect(allowedRoutes(built, decodeMuxState(board(0))).map((row) => row.action)).toEqual(['resign', 'pawn']);
    expect(allowedRoutes(built, decodeMuxState(board(1))).map((row) => row.action)).toEqual(['resign', 'line']);
    expect(allowedRoutes(built, decodeMuxState(board(2)))).toEqual([]);
  });

  it('builds one unsigned successor and keeps the covenant id', () => {
    const built = family();
    const state = board(0);
    const next = board(0);
    next[1] = 1;
    const id = 'ab'.repeat(32);
    const plan = successorPlan({
      family: built,
      state,
      action: 'pawn',
      nextState: next,
      covenantId: id,
    });
    expect(plan.ok).toBe(true);
    expect(plan.submit).toBe(false);
    expect(plan.signed).toBe(false);
    expect(plan.broadcast).toBe(false);
    expect(plan.sendsKas).toBe(false);
    expect(plan.transactionId).toBe('');
    expect(plan.exec_verified).toBe(false);
    expect(plan.covenantId).toBe(id);
    expect(plan.workerId).toBe('pawn');
    expect(plan.sites).toBe(1);
    const closed = successorPlan({
      family: built,
      state: board(1),
      action: 'pawn',
      nextState: next,
      covenantId: id,
    });
    expect(closed.ok).toBe(false);
    expect(closed.transactionId).toBe('');
    expect(closed.submit).toBe(false);
  });
});
