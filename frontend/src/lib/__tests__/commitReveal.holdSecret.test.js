import { describe, expect, it } from 'vitest';
import { commitOfSecret, newCommitPair, holdRaffleSecret, afterRaffleGenesis } from '../commitReveal.js';

describe('holdRaffleSecret', () => {
  it('posts the secret to the hold path and retries a missing raffle record', async () => {
    const pair = newCommitPair();
    const gtx = 'ab'.repeat(32);
    const calls = [];
    const post = async (path, body) => {
      calls.push({ path, body });
      if (calls.length < 3) return { ok: false, status: 404, body: { success: false, error: 'No raffle is recorded for that genesis transaction.' } };
      return { ok: true, status: 200, body: { success: true, held: 'written' } };
    };
    const waits = [];
    const r = await holdRaffleSecret({
      commitHex: pair.commitHex,
      secretHex: pair.secretHex,
      genesisTxId: gtx,
      post,
      sleep: async (ms) => { waits.push(ms); },
      tries: 5,
      waitMs: 10,
    });
    expect(r).toEqual({ ok: true, held: 'written' });
    expect(calls).toHaveLength(3);
    expect(calls[0].path).toBe('/raffle/hold-secret');
    expect(calls[0].body.commit_hex).toBe(pair.commitHex);
    expect(calls[0].body.secret_hex).toBe(pair.secretHex);
    expect(calls[0].body.genesis_tx_id).toBe(gtx);
    expect(waits).toHaveLength(2);
  });

  it('does not retry a hash mismatch and does not throw', async () => {
    const pair = newCommitPair();
    const r = await holdRaffleSecret({
      commitHex: pair.commitHex,
      secretHex: commitOfSecret(pair.secretHex) === pair.commitHex ? '22'.repeat(32) : pair.secretHex,
      genesisTxId: 'ab'.repeat(32),
      post: async () => { throw new Error('should not post'); },
      tries: 2,
    });
    expect(r.ok).toBe(false);
    expect(r.error).toBe('mismatch');
  });
});

describe('afterRaffleGenesis', () => {
  it('holds only raffle creates when the local secret is present', async () => {
    const pair = newCommitPair();
    const held = [];
    const r = await afterRaffleGenesis({
      kind: 'raffle',
      txid: 'ab'.repeat(32),
      commitHex: pair.commitHex,
      load: () => pair.secretHex,
      hold: async (args) => { held.push(args); return { ok: true, held: 'written' }; },
    });
    expect(r).toEqual({ ok: true, held: 'written' });
    expect(held).toHaveLength(1);
    const skip = await afterRaffleGenesis({ kind: 'tic_match', txid: 'ab'.repeat(32), commitHex: pair.commitHex, hold: async () => { throw new Error('no'); } });
    expect(skip.skipped).toBe(true);
  });
});
