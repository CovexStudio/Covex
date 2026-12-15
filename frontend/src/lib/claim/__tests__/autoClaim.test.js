import { describe, expect, it, vi } from 'vitest';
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
    expect(claimPathOf(handoff)).toBe('/sandbox?claim=kaspa%3Apabc#claim'); // CC-CLAIM: claiming lives in Build
  });
});

describe('auto claim', () => {
  it('builds the proof with the covenant id and genesis transaction', () => {
    const b = proveBody({ handoff, address: 'kaspa:qme', signature: { signature: 'sig' }, nonce: 'n' });
    expect(b).toMatchObject({ target: 'kaspa:pabc', signer_address: 'kaspa:qme', signature: 'sig', nonce: 'n', covenant_id: C64, genesis_tx_id: T64, source: 'contract X() {}' });
    expect(b.site).toEqual({ name: 'Vault box', description: '', listed: false });
  });
  it('waits for the coin, signs the challenge and proves', async () => {
    const lookupTarget = vi.fn().mockResolvedValueOnce({ on_chain: false }).mockResolvedValueOnce({ on_chain: true });
    const api = { lookupTarget, challenge: vi.fn().mockResolvedValue({ message: 'm', nonce: 'n' }), prove: vi.fn().mockResolvedValue({ ok: true, claim: { script_hash: H64, covenant_id: C64 } }) };
    const stages = [];
    const r = await autoClaim({ handoff, address: 'kaspa:qme', signMessage: async () => 'sig', onStage: (s) => stages.push(s), api, sleep: async () => {}, backoff: [1, 1] });
    expect(r).toMatchObject({ ok: true, key: C64 });
    expect(stages).toEqual(['waiting', 'challenge', 'sign', 'prove']);
    expect(api.challenge).toHaveBeenCalledWith(H64);
    expect(api.prove.mock.calls[0][0].covenant_id).toBe(C64);
  });
  it('says so when the node never shows the coin and when the wallet says no', async () => {
    const api = { lookupTarget: async () => ({ on_chain: false }), challenge: vi.fn(), prove: vi.fn() };
    expect(await autoClaim({ handoff, address: 'kaspa:qme', signMessage: async () => 's', api, sleep: async () => {}, backoff: [1] })).toMatchObject({ ok: false, code: 'not_yet' });
    expect(api.challenge).not.toHaveBeenCalled();
    const ok = { lookupTarget: async () => ({ on_chain: true }), challenge: async () => ({ message: 'm', nonce: 'n' }), prove: vi.fn() };
    const r = await autoClaim({ handoff, address: 'kaspa:qme', signMessage: async () => { throw new Error('User rejected'); }, api: ok, sleep: async () => {}, backoff: [] });
    expect(r).toMatchObject({ ok: false, error: 'You cancelled the signature. Nothing was claimed.' });
    expect(ok.prove).not.toHaveBeenCalled();
  });
  it('treats an earlier claim by the same wallet as done and a refusal as an error', async () => {
    const base = { lookupTarget: async () => ({ on_chain: true }), challenge: async () => ({ message: 'm', nonce: 'n' }) };
    const mine = await autoClaim({ handoff, address: 'kaspa:qme', signMessage: async () => 's', api: { ...base, prove: async () => ({ ok: false, code: 'already_yours', claim: { script_hash: H64, claimer_address: 'kaspa:qme' } }) }, sleep: async () => {}, backoff: [] });
    expect(mine).toMatchObject({ ok: true, key: C64 });
    const no = await autoClaim({ handoff, address: 'kaspa:qme', signMessage: async () => 's', api: { ...base, prove: async () => ({ ok: false, code: 'bad', error: 'Nope.' }) }, sleep: async () => {}, backoff: [] });
    expect(no).toMatchObject({ ok: false, error: 'Nope.' });
  });
  it('needs a handoff, a wallet and a signer first', async () => {
    expect((await autoClaim({ handoff: null, address: 'a', signMessage() {} })).code).toBe('no_handoff');
    expect((await autoClaim({ handoff, address: '', signMessage() {} })).code).toBe('no_wallet');
    expect((await autoClaim({ handoff, address: 'a' })).code).toBe('no_sign');
  });
});
