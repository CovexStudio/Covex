// The creator tools stay generic. Same check as publish.
import { describe, expect, it } from 'vitest';
import { readIndexedTx } from '../api.js';
import { checkPlatformGeneric, KIND_TERMS } from '../../../../scripts/check-platform-generic.mjs';

describe('generic creator tools', () => {
  it('only accepts a matching public transaction when following a generated action', async () => {
    const txid = 'a'.repeat(64);
    const response = transaction_id => async (_url, opts) => {
      expect(opts.cache).toBe('no-store');
      return { ok: true, json: async () => ({ transaction_id, outputs: [] }) };
    };
    await expect(readIndexedTx(txid, { fetchImpl: response('b'.repeat(64)) })).rejects.toThrow('another transaction');
    await expect(readIndexedTx(txid, { fetchImpl: response(txid) })).resolves.toMatchObject({ transaction_id: txid });
  });
  it('Studio has no event specific code or starter code outside the shrinking quarantine', () => {
    const r = checkPlatformGeneric();
    expect(r.problems).toEqual([]);
  });
  it('knows the legacy kind names', () => {
    for (const w of ['tic_match', 'connect4', 'checkers', 'raffle', 'price_event', 'guess_cent', 'dead_switch', 'Kasparov']) {
      expect(w.match(KIND_TERMS)).toBeTruthy();
    }
  });
});
