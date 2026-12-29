import { describe, expect, it, vi } from 'vitest';
import { scriptHashOf, p2shAddressOf } from '../claimModel.js';
import { autoClaim, proveBody } from '../autoClaim.js';
import { claimPathOf, clearHandoff, handoffFrom, readHandoff, saveHandoff, sitePathOf } from '../publishHandoff.js';

const H64 = 'ab'.repeat(32);
const C64 = 'cd'.repeat(32);
const T64 = 'ef'.repeat(32);
const handoff = handoffFrom({ source: 'contract X() {}', constructorArgs: [{ kind: 'int', value: 1, data: 1 }], redeemHex: '51', scriptHash: H64, address: 'kaspa:pabc', covenantId: C64, genesisTxId: T64, contract: 'vault_box' });
const mem = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, v), removeItem: (k) => m.delete(k) }; };

describe('handoff', () => {
  it('keeps only public facts and round trips through session storage', () => {
    const s = mem();
    expect(saveHandoff(handoff, s)).toBe(true);
    expect(readHandoff(s)).toMatchObject({ script_hash: H64, covenant_id: C64, genesis_tx_id: T64, contract: 'vault_box' });
    clearHandoff(s);
    expect(readHandoff(s)).toBe(null);
  });
  it('drops a malformed id and refuses to read junk', () => {
    expect(handoffFrom({ source: '', scriptHash: H64, covenantId: 'nope', genesisTxId: 'x' })).toMatchObject({ covenant_id: '', genesis_tx_id: '' });
    const s = mem(); s.setItem('covex:publish-handoff', '{"script_hash":"zz"}');
    expect(readHandoff(s)).toBe(null);
  });
  it('opens the site under the covenant id, else the script hash', () => {
    expect(sitePathOf(handoff)).toBe(`/studio/s/${C64}?edit=1`);
    expect(sitePathOf({ script_hash: H64 }, { edit: false })).toBe(`/studio/s/${H64}`);
    expect(claimPathOf(handoff)).toBe('/sandbox?claim=kaspa%3Apabc#claim'); //  claiming lives in Build
  });
});

describe('auto claim', () => {
  it('builds the proof with the covenant id and genesis transaction', () => {
    const b = proveBody({ handoff, address: 'kaspa:qme', signature: { signature: 'sig' }, nonce: 'n' });
    expect(b).toMatchObject({ target: 'kaspa:pabc', signer_address: 'kaspa:qme', signature: 'sig', nonce: 'n', covenant_id: C64, genesis_tx_id: T64, source: 'contract X() {}' });
    expect(b.site).toEqual({ name: 'Vault box', description: '', listed: false });
  });
  const hash = scriptHashOf('51');
  const deployed = { ...handoff, script_hash: hash, address: p2shAddressOf(hash) };
  const outpoint = { tx_id: T64, index: 0 };
  const coin = { ...outpoint, covenant_id: C64, value_sompi: 1 };
  const lookup = { ok: true, script_hash: hash, address: deployed.address, on_chain: true, balance_sompi: 1, coins: [coin] };
  const nonce = 'b266a175-2804-4c60-b12b-f688a3c8dbe0';
  const prompt = { ok: true, nonce, message: 'covex-claim-output:' + hash + ':' + T64 + ':0:' + nonce };
  const receipt = { script_hash: hash, covenant_id: C64, claimer_address: 'kaspa:qme', coin_at_claim: coin };

  it('waits for the coin, signs the challenge and proves', async () => {
    const lookupTarget = vi.fn().mockResolvedValueOnce({ on_chain: false }).mockResolvedValueOnce(lookup);
    const api = { lookupTarget, challenge: vi.fn().mockResolvedValue(prompt), prove: vi.fn().mockResolvedValue({ ok: true, claim: receipt }) };
    const stages = [];
    const r = await autoClaim({ handoff: deployed, address: 'kaspa:qme', signMessage: async () => 'sig', onStage: (s) => stages.push(s), api, sleep: async () => {}, backoff: [1, 1] });
    expect(r).toMatchObject({ ok: true, key: C64 });
    expect(stages).toEqual(['waiting', 'challenge', 'sign', 'prove']);
    expect(api.challenge).toHaveBeenCalledWith(hash, 'output', outpoint);
    expect(api.prove.mock.calls[0][0].outpoint).toEqual(outpoint);
    expect(api.prove.mock.calls[0][0].covenant_id).toBe(C64);
  });
  it('says so when the node never shows the coin and when the wallet says no', async () => {
    const api = { lookupTarget: async () => ({ on_chain: false }), challenge: vi.fn(), prove: vi.fn() };
    expect(await autoClaim({ handoff: deployed, address: 'kaspa:qme', signMessage: async () => 's', api, sleep: async () => {}, backoff: [1] })).toMatchObject({ ok: false, code: 'not_yet' });
    expect(api.challenge).not.toHaveBeenCalled();
    const ok = { lookupTarget: async () => (lookup), challenge: async () => (prompt), prove: vi.fn() };
    const r = await autoClaim({ handoff: deployed, address: 'kaspa:qme', signMessage: async () => { throw new Error('User rejected'); }, api: ok, sleep: async () => {}, backoff: [] });
    expect(r).toMatchObject({ ok: false, error: 'You cancelled the signature. Nothing was claimed.' });
    expect(ok.prove).not.toHaveBeenCalled();
  });
  it('treats an earlier claim by the same wallet as done and a refusal as an error', async () => {
    const base = { lookupTarget: async () => (lookup), challenge: async () => (prompt) };
    const mine = await autoClaim({ handoff: deployed, address: 'kaspa:qme', signMessage: async () => 's', api: { ...base, prove: async () => ({ ok: false, code: 'already_yours', claim: receipt }) }, sleep: async () => {}, backoff: [] });
    expect(mine).toMatchObject({ ok: true, key: C64 });
    const no = await autoClaim({ handoff: deployed, address: 'kaspa:qme', signMessage: async () => 's', api: { ...base, prove: async () => ({ ok: false, code: 'bad', error: 'Nope.' }) }, sleep: async () => {}, backoff: [] });
    expect(no).toMatchObject({ ok: false, error: 'Nope.' });
  });
  it('refuses another output, ambiguity, a stale handoff or an unbound prompt before signing', async () => {
    const signMessage = vi.fn();
    const prove = vi.fn();
    for (const [result, challenge] of [
      [{ ...lookup, coins: [coin, { ...coin, index: 1 }], balance_sompi: 2 }, prompt],
      [{ ...lookup, coins: [{ ...coin, tx_id: H64 }] }, prompt],
      [{ ...lookup, coins: [{ ...coin, covenant_id: H64 }] }, prompt],
      [lookup, { ...prompt, message: 'covex-claim:' + hash + ':' + nonce }],
    ]) {
      const api = { lookupTarget: async () => result, challenge: async () => challenge, prove };
      const answer = await autoClaim({ handoff: deployed, address: 'kaspa:qme', signMessage, api, backoff: [] });
      expect(answer.ok).toBe(false);
    }
    expect(signMessage).not.toHaveBeenCalled();
    expect(prove).not.toHaveBeenCalled();
  });
  it('rejects a receipt for another account, amount, covenant or output', async () => {
    for (const patch of [{ claimer_address: 'kaspa:qother' }, { coin_at_claim: { ...coin, value_sompi: 2 } },
      { coin_at_claim: { ...coin, index: 1 } }, { covenant_id: T64 }]) {
      const api = { lookupTarget: async () => lookup, challenge: async () => prompt,
        prove: async () => ({ ok: true, claim: { ...receipt, ...patch } }) };
      const answer = await autoClaim({ handoff: deployed, address: 'kaspa:qme', signMessage: async () => 'sig', api, backoff: [] });
      expect(answer).toMatchObject({ ok: false, error: expect.stringMatching(/receipt/i) });
    }
  });
  it('needs a handoff, a wallet and a signer first', async () => {
    expect((await autoClaim({ handoff: null, address: 'a', signMessage() {} })).code).toBe('no_handoff');
    expect((await autoClaim({ handoff: deployed, address: '', signMessage() {} })).code).toBe('no_wallet');
    expect((await autoClaim({ handoff: deployed, address: 'a' })).code).toBe('no_sign');
  });
});
