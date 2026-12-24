import { afterEach, expect, it, vi } from 'vitest';
import { schnorr } from '@noble/curves/secp256k1';
import { encodeKaspaAddress } from '../../../lib/multiparty/kaspaAddress.js';
import { signMessageWithKey } from '../../../wallet/core/signMessage.js';
import { openSession, workspaceChoice } from '../ideApi.js';
import { fundedPage } from '../fundedPage.js';
import { checkUpdate, publicationRoot } from '../publicationRoot.js';
import { readCanvas, CANVAS_FILE } from '../ideCanvas.js';
import { compileFacts } from '../../../lib/platform/workbench.js';

afterEach(() => vi.unstubAllGlobals());

it.each(['valid', 'address', 'message', 'nonce', 'signature', 'expired', 'account'])('checks the Studio workspace challenge and receipt (%s)', async mode => {
  const key = schnorr.utils.randomPrivateKey();
  const address = encodeKaspaAddress(schnorr.getPublicKey(key));
  const nonce = '446b81d8-6ede-45ca-8309-b5a3f654a195';
  const message = ['Covex Studio', 'purpose: workspace', 'address: ' + address, 'nonce: ' + nonce].join('\n');
  const signer = vi.fn(m => signMessageWithKey(m, mode === 'signature' ? schnorr.utils.randomPrivateKey() : key));
  const mock = vi.fn(async url => ({ ok: true, json: async () => url.includes('challenge')
    ? { nonce: mode === 'nonce' ? '' : nonce, message: mode === 'message' ? message + ' ' : message }
    : { address: mode === 'address' ? '' : address, token: '0'.repeat(64), expires: mode === 'expired' ? 1 : Math.floor(Date.now()/1000) + 600 } }));
  vi.stubGlobal('fetch', mock);
  const result = openSession(address, signer, () => mode !== 'account' || !signer.mock.calls.length);
  if (mode === 'valid') await expect(result).resolves.toMatchObject({ address });
  else await expect(result).rejects.toThrow();
  expect(signer).toHaveBeenCalledTimes(['nonce', 'message'].includes(mode) ? 0 : 1);
  expect(mock).toHaveBeenCalledTimes(['valid','address','expired'].includes(mode) ? 2 : 1);
});

const entry = { txid: 'a'.repeat(64), index: 3, contract: 'Mine', source: 'source', owner: 'Creator', constructor_args: [{kind:'int',value:1}], network:'mainnet', submission:'accepted' };
const facts = compileFacts({ success:true, script_hex:'51',contract_name:entry.contract });
const read = { checked:true, coins:[{ txid:entry.txid, index:3, daa:'100', script:facts.spk }] };
const root = { contract: entry.contract, txid: entry.txid, index: entry.index, covenant_id:'' };

it('preserves the reviewed source, lock, owner, output and UTXO evidence on publication', async () => {
  const compile = vi.fn(async () => facts);
  const latest = vi.fn(async () => read);
  await expect(publicationRoot(entry, facts, 'Creator', compile, latest)).resolves.toEqual(root);
  expect(compile.mock.calls[0]).toEqual([entry.source,entry.constructor_args]);
  await expect(publicationRoot(entry, facts, 'Other', compile, latest)).rejects.toThrow();
  await expect(publicationRoot(entry, facts, 'Creator', async () => ({...facts,scriptHex:'52'}), latest)).rejects.toThrow();
  await expect(publicationRoot(entry, facts, 'Creator', compile, async () => ({checked:true,coins:[]}))).rejects.toThrow();
});

it('refuses to merge contracts with a different source or constructor', () => {
  const c = {name:entry.contract, source:entry.source, ctor_args:entry.constructor_args};
  expect(() => checkUpdate([c],[{...c}])).not.toThrow();
  expect(() => checkUpdate([c],[{...c,source:'unrelated'}])).toThrow();
  expect(() => checkUpdate([c],[{...c,ctor_args:[]}])).toThrow();
});

it('generates an editable layout with no signing or owner information', () => {
  const files = fundedPage('My <new> design', entry);
  const { doc } = readCanvas(files[CANVAS_FILE]);
  expect(doc.boards.page.items[1].text).toBe('My <new> design');
  expect(files['index.html']).toContain(entry.txid);
  expect(files['index.html']).not.toContain('<new>');
  expect(files['app.js']).toContain('Covex.registry.instances()');
  expect(JSON.stringify(files)).not.toMatch(/Creator|Covex\.tx|wallet\.sign/);
});

it('restores local text and assets without losing the previous version on quota failure', async () => {
  const { localFiles, saveLocalFiles, readDraft } = await import('../ideApi.js');
  const storage = new Map();
  vi.stubGlobal('localStorage', {
    setItem: (k, v) => { if (v.length > 1000) throw new Error('full'); storage.set(k, v); },
    getItem: k => storage.get(k),
  });
  const files = { 'index.html': { text:'Sample' }, 'assets/art.png': { bytes: Uint8Array.of(0,128,255) } };
  expect(saveLocalFiles(entry.txid, files, {})).toBe(true);
  expect(saveLocalFiles(entry.txid, { 'index.html': {text:'x'.repeat(1010)} }, {})).toBe(false);
  expect(localFiles(readDraft(entry.txid))).toEqual(files);
});

it('protects an older cloud project even when the response arrives after local autosave', () => {
  const local = { 'index.html': { text:'Sample' } };
  const remote = { 'index.html': 'U2FtcGxl' };
  const starter = { 'index.html': { text:'Generated' } };
  expect(workspaceChoice(remote, starter, true)).toBe('restore');
  expect(workspaceChoice(remote, starter, false)).toBe('conflict');
  expect(workspaceChoice(remote, local, false)).toBe('equal');
  expect(workspaceChoice({}, local, true)).toBe('upload');
  expect(workspaceChoice({ ...remote, 'asset.txt': '' }, local, false)).toBe('conflict');
});

// Synthetic covenant claimed in Build and opened in Studio from the claim record (no compiler ABI in saved artifact).
async function claimedSample() {
  const { mineFromClaim } = await import('../../../lib/claim/claimedWorkspace.js');
  const { compileSource } = await import('../ideChain.js');
  const cid = '1'.repeat(64);
  const txid = '2'.repeat(64);
  const scriptHex = '6b20' + '3'.repeat(64) + '6c51';
  const scriptHash = compileFacts({ success: true, script_hex: scriptHex, contract_name: 'SampleHub' }).spk.slice(4, 68);
  const me = 'kaspa:qqexampleclaimer000000000000000000000000000000000000000000';
  const ctorArgs = [{ kind: 'int', value: 100 }];
  const body = {
    ok: true,
    covenant_id: cid,
    latest_script_hex: scriptHex,
    claim: {
      covenant_id: cid,
      claimer_address: me,
      script_hash: scriptHash,
      redeem_hex: scriptHex,
      source: 'contract SampleHub(int feeBps) { entrypoint spend() { require(feeBps > 0); } }',
      source_compile: { contract: 'SampleHub' },
      constructor_args: ctorArgs,
      latest_coin: { tx_id: txid, index: 0, value_sompi: '100000000', daa_score: '1000' },
    },
    coins: [{ tx_id: txid, index: 0, value_sompi: '100000000', daa_score: '1000' }],
  };
  const store = new Map();
  vi.stubGlobal('localStorage', { getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, v), removeItem: k => store.delete(k) });
  const claimed = mineFromClaim(body, { me, cid });
  vi.stubGlobal('fetch', vi.fn(async () => ({
    ok: true,
    json: async () => ({
      success: true,
      contract_name: 'SampleHub',
      script_hex: scriptHex,
      abi: { contracts: { SampleHub: { compiled: { state_span: { offset: 1, len: 33 } }, entries: { spend: { inputs: [] } } } } },
    }),
  })));
  const studioFacts = await compileSource(claimed.source, claimed.constructor_args, claimed.artifact);
  const observe = async () => ({
    checked: true,
    coin: { observed: true, covenant_id: cid, daa_score: '1000', unspent: true, tx_id: claimed.txid, index: 0, value_sompi: '100000000', redeem_hex: scriptHex },
    coins: [{ txid: claimed.txid, index: 0, amount: '100000000', daa: '1000', script: studioFacts.spk, covenant_id: cid }],
  });
  return { claimed, me, studioFacts, observe, compileSource };
}

it('publishes a covenant claimed in Build whose saved script carries no state span', async () => {
  const { claimed, me, studioFacts, observe, compileSource } = await claimedSample();
  expect(claimed).toMatchObject({ claimed: true, owner: me, contract: 'SampleHub' });
  expect(claimed.artifact.abi).toBeNull();
  const fresh = await compileSource(claimed.source, claimed.constructor_args);
  expect(studioFacts.scriptHex).toBe(fresh.scriptHex);
  expect([studioFacts.stateOffset, studioFacts.stateLen]).toEqual([0, 0]);
  expect([fresh.stateOffset, fresh.stateLen]).toEqual([1, 33]);
  await expect(publicationRoot(claimed, studioFacts, me, compileSource, observe)).resolves.toEqual({
    contract: 'SampleHub', txid: claimed.txid, index: 0, covenant_id: claimed.covenant_id,
  });
});

it('still refuses a claimed covenant whose source no longer compiles to the funded script', async () => {
  const { claimed, me, studioFacts, observe, compileSource } = await claimedSample();
  const fresh = await compileSource(claimed.source, claimed.constructor_args);
  const flip = fresh.scriptHex.slice(0, -2) + (fresh.scriptHex.endsWith('00') ? '01' : '00');
  await expect(publicationRoot(claimed, studioFacts, me, async () => ({ ...fresh, scriptHex: flip }), observe)).rejects.toThrow(/no longer reproduce/);
  await expect(publicationRoot(claimed, studioFacts, me, async () => ({ ...fresh, contract: 'Other' }), observe)).rejects.toThrow(/no longer reproduce/);
  await expect(publicationRoot(claimed, studioFacts, 'kaspa:someone-else', compileSource, observe)).rejects.toThrow();
  await expect(publicationRoot(claimed, { ...fresh, stateLen: fresh.stateLen + 1 }, me, compileSource, observe)).rejects.toThrow(/no longer reproduce/);
  await expect(publicationRoot(claimed, { ...fresh, stateOffset: 0 }, me, compileSource, observe)).rejects.toThrow(/no longer reproduce/);
  await expect(publicationRoot({ ...claimed, script_hash: 'f'.repeat(64) }, studioFacts, me, compileSource, observe)).rejects.toThrow(/no longer reproduce/);
});
