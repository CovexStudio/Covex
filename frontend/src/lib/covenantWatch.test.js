import { describe, expect, it } from 'vitest';
import { LOCAL_COVENANT_ID, lookupCovenantId } from './covenantWatch.js';

describe('covenant index lookup', () => {
  it('says the local id is absent when the index answers 404', async () => {
    const calls = [];
    const result = await lookupCovenantId(LOCAL_COVENANT_ID, async (url) => {
      calls.push(url);
      return { status: 404, ok: false, json: async () => ({}) };
    });
    expect(calls[0]).toContain(`/covenants/${LOCAL_COVENANT_ID}`);
    expect(result.found).toBe(false);
    expect(result.sentence).toBe('This id is not in the Covex index.');
  });

  it('names an indexed covenant without calling that a state decode', async () => {
    const id = 'ab'.repeat(32);
    const result = await lookupCovenantId(id, async () => ({
      status: 200,
      ok: true,
      json: async () => ({ name: 'vault', tx_id: id }),
    }));
    expect(result.found).toBe(true);
    expect(result.sentence).toContain('vault is in the Covex index');
    expect(result.sentence).toContain('does not decode covenant state');
  });

  it('reads the wrapped covenant record the detail route returns', async () => {
    const genesis = 'c5'.repeat(32);
    const tx = 'b3'.repeat(32);
    const result = await lookupCovenantId(genesis, async () => ({
      status: 200,
      ok: true,
      json: async () => ({ covenant: { name: 'covenant', tx_id: tx } }),
    }));
    expect(result.found).toBe(true);
    expect(result.txId).toBe(tx);
    expect(result.sentence).toContain(tx);
    expect(result.sentence).toContain('does not decode covenant state');
  });

  it('refuses a short id before calling the index', async () => {
    let called = false;
    const result = await lookupCovenantId('07', async () => {
      called = true;
      return { status: 200, ok: true, json: async () => ({}) };
    });
    expect(called).toBe(false);
    expect(result.sentence).toBe('An id is 64 hex characters.');
  });
});
