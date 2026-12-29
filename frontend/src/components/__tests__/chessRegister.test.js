import { describe, it, expect } from 'vitest';
import { registerOpenedGame } from '../../lib/chessGameReads.js';

const TX = 'ab'.repeat(32);
const noPause = async () => {};

describe('registerOpenedGame', () => {
  it('waits for the game coin, then registers', async () => {
    const seen = [[], [], [{ outpoint: { transactionId: TX } }]];
    const calls = [];
    const ok = await registerOpenedGame({
      get: async () => seen.shift() || [],
      post: async (p, b) => { calls.push([p, b]); return { ok: true, status: 200 }; },
      hash: 'h', txid: TX, redeemHex: '00', coinAddress: 'kaspa:p', pause: noPause,
    });
    expect(ok).toBe(true);
    expect(seen.length).toBe(0);
    expect(calls).toHaveLength(1);
    expect(calls[0][0]).toBe('/chess/table/h/games');
  });

  it('retries a 409 coin is not unspent and stops on already', async () => {
    const replies = [{ ok: false, status: 409, body: { error: 'coin is not unspent' } }, { ok: false, status: 409, body: { error: 'already registered' } }];
    let n = 0;
    const ok = await registerOpenedGame({ get: async () => [], post: async () => { n += 1; return replies.shift(); }, hash: 'h', txid: TX, redeemHex: '00', pause: noPause });
    expect(ok).toBe(true);
    expect(n).toBe(2);
  });

  it('gives up at once on a 400', async () => {
    let n = 0;
    const ok = await registerOpenedGame({ get: async () => [], post: async () => { n += 1; return { ok: false, status: 400, body: { error: 'bad' } }; }, hash: 'h', txid: TX, redeemHex: '00', pause: noPause });
    expect(ok).toBe(false);
    expect(n).toBe(1);
  });
});
