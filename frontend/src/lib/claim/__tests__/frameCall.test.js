// CC-47 (owner t31u): generic multi covenant calls from a creator's own site UI.
import { describe, expect, it, vi } from 'vitest';
import { buildCallPlan } from '../claimCall.js';
import { p2shAddressOf, scriptHashOf } from '../claimModel.js';
import { genesisCovenantId, genesisPayloadHex } from '../../gamePlay.js';
import { planFrameCall, readFrameCall, readFrameCoin, redeemForCoin, runFrameCall, scriptHashOfAddress } from '../frameCall.js';

const TX = 'ab'.repeat(32);
const PARENT_ID = 'cd'.repeat(32);
const WALLET = 'kaspa:qrmft2yka0q9h2ajvf3u9q4mhrtjds89gx86wu5c6uyhwv29uh9wkx3aekhwm';
const XONLY = 'f695a896ebc05babb26263c282bbb8d726c0e5418fa77298d709773145e5caeb';
// A parent with an 8 byte int state at offset 1 (OP_TRUE, push 8, value, OP_DROP ...).
const PARENT = `51080100000000000000750000`;
const CHILD = `5108090000000000000075${'00'.repeat(4)}`;
const addrOf = (r) => p2shAddressOf(scriptHashOf(r));
const ENTRY = { name: 'open', dispatch_tag: 'a0b0c0d0', params: [{ name: 'n', type: { kind: 'int' } }] };

function memStore() { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v) }; }
const compile = vi.fn(async (source) => (source === 'child' ? { redeemHex: CHILD, entries: [], span: { offset: 1, len: 9 } } : { redeemHex: PARENT, entries: [ENTRY], span: { offset: 1, len: 9 } }));

function fakeFetch(routes) {
  return vi.fn(async (url) => {
    const path = String(url).replace(/^.*\/api/, '');
    const hit = Object.keys(routes).find((k) => path.startsWith(k));
    const body = hit ? routes[hit] : null;
    return { ok: !!hit, status: hit ? 200 : 404, json: async () => body };
  });
}
const lineage = { '/covenant-coin/': { success: true, current_coin: { tx_id: TX, index: 0, value_sompi: 100000000, address: addrOf(PARENT), redeem_hex: PARENT, unspent: true } } };

describe('spawn outputs in a call (KIP-20 genesis authorized by the called coin)', () => {
  it('gives the new covenant the genesis id of the called outpoint and carries its script', () => {
    const plan = buildCallPlan({
      entry: ENTRY, redeemHex: PARENT, coin: { tx_id: TX, index: 1, value_sompi: 100000000 }, values: { n: '2' }, covenantId: PARENT_ID,
      outputs: [{ keep: true, sompi: 60000000n, redeemHex: PARENT }, { spawn: true, sompi: 40000000n, redeemHex: CHILD }],
    });
    const spk = `aa20${scriptHashOf(CHILD)}87`;
    const id = genesisCovenantId(TX, 1, [[1, '40000000', spk]]);
    expect(plan.outputs[0].covenant).toEqual({ authorizing_input: 0, covenant_id: PARENT_ID });
    expect(plan.outputs[1].covenant).toEqual({ authorizing_input: 0, covenant_id: id });
    expect(plan.outputs[1].script_public_key_hex).toBe(spk);
    expect(plan.payload_hex).toBe(genesisPayloadHex(CHILD));
    expect(plan.spawned).toEqual([{ output_index: 1, covenant_id: id, redeem_hex: CHILD, script_hash: scriptHashOf(CHILD), value_sompi: '40000000' }]);
  });
  it('groups spawn outputs: one id per group, no payload when the scripts differ', () => {
    const plan = buildCallPlan({
      entry: ENTRY, redeemHex: PARENT, coin: { tx_id: TX, index: 0, value_sompi: 100000000 }, values: { n: '1' }, covenantId: PARENT_ID,
      outputs: [{ spawn: true, sompi: 30000000n, redeemHex: CHILD }, { spawn: true, sompi: 30000000n, redeemHex: PARENT, group: 'b' }],
    });
    expect(plan.outputs[0].covenant.covenant_id).not.toBe(plan.outputs[1].covenant.covenant_id);
    expect(plan.payload_hex).toBeUndefined();
    expect(plan.spawned).toHaveLength(2);
  });
  it('refuses an output that both stays and spawns, and a spawn with no script', () => {
    const base = { entry: ENTRY, redeemHex: PARENT, coin: { tx_id: TX, index: 0, value_sompi: 100000000 }, values: { n: '1' }, covenantId: PARENT_ID };
    expect(() => buildCallPlan({ ...base, outputs: [{ spawn: true, keep: true, sompi: 1n, redeemHex: CHILD }] })).toThrow('cannot both stay');
    expect(() => buildCallPlan({ ...base, outputs: [{ spawn: true, sompi: 1n, redeemHex: '' }] })).toThrow('compiled script');
  });
  it('leaves a plain call unchanged (no payload, no spawned list)', () => {
    const plan = buildCallPlan({ entry: ENTRY, redeemHex: PARENT, coin: { tx_id: TX, index: 0, value_sompi: 100000000 }, values: { n: '1' }, outputs: [{ address: WALLET, sompi: 90000000n }] });
    expect(plan.payload_hex).toBeUndefined();
    expect(plan.spawned).toBeUndefined();
  });
});

describe('readFrameCall', () => {
  it('needs a target, an entry and outputs', () => {
    expect(() => readFrameCall({})).toThrow('Name the covenant');
    expect(() => readFrameCall({ target: { covenantId: PARENT_ID } })).toThrow('Name the entry');
    expect(() => readFrameCall({ target: { covenantId: PARENT_ID }, entry: 'open', source: 'x', outputs: [] })).toThrow('1 to 8 outputs');
  });
  it('reads pay, keep and spawn outputs with KAS amounts', () => {
    const r = readFrameCall({ target: { covenantId: PARENT_ID }, entry: 'open', source: 'parent', stateFields: [{ name: 'n', type: 'int' }],
      outputs: [{ keep: true, rest: true, state: { n: '2' } }, { spawn: true, kas: '0.4', source: 'child' }, { to: WALLET, kas: '0.1' }] });
    expect(r.outputs.map((o) => o.kind)).toEqual(['keep', 'spawn', 'pay']);
    expect(r.outputs[1].sompi).toBe(40000000n);
    expect(r.outputs[2].sompi).toBe(10000000n);
  });
  it('refuses keep without stateFields, two rest outputs and a bad address', () => {
    const t = { target: { covenantId: PARENT_ID }, entry: 'open', source: 'parent' };
    expect(() => readFrameCall({ ...t, outputs: [{ keep: true, kas: '1' }] })).toThrow('stateFields');
    expect(() => readFrameCall({ ...t, outputs: [{ to: WALLET, rest: true }, { to: WALLET, rest: true }] })).toThrow('Only one output');
    expect(() => readFrameCall({ ...t, outputs: [{ to: 'bob', kas: '1' }] })).toThrow('kaspa: address');
  });
});

describe('planFrameCall and runFrameCall', () => {
  it('builds from the followed coin: new state, a spawned covenant and the rest kept', async () => {
    const req = readFrameCall({ target: { covenantId: PARENT_ID }, entry: 'open', values: { n: '2' }, source: 'parent', stateFields: [{ name: 'n', type: 'int' }],
      outputs: [{ keep: true, rest: true, state: { n: '2' } }, { spawn: true, kas: '0.4', source: 'child' }] });
    const { plan, redeem, fee } = await planFrameCall(req, { compile, fetchImpl: fakeFetch(lineage), storage: memStore() });
    expect(redeem).toBe(PARENT);
    expect(plan.outputs[0].value_sompi).toBe('60000000');
    expect(plan.outputs[0].redeem_hex).toBe('51080200000000000000750000');
    expect(plan.outputs[1].covenant.covenant_id).toBe(genesisCovenantId(TX, 0, [[1, '40000000', `aa20${scriptHashOf(CHILD)}87`]]));
    expect(fee > 0n).toBe(true);
  });
  it('refuses a script that does not hash to the live coin', async () => {
    const other = { '/covenant-coin/': { success: true, current_coin: { ...lineage['/covenant-coin/'].current_coin, address: addrOf(CHILD), redeem_hex: '' } } };
    const req = readFrameCall({ target: { covenantId: PARENT_ID }, entry: 'open', source: 'parent', outputs: [{ to: WALLET, kas: '0.5' }] });
    await expect(planFrameCall(req, { compile, fetchImpl: fakeFetch(other), storage: memStore() })).rejects.toThrow('not known here');
  });
  it('always opens the wallet, checks with the engine, then sends and reports the spawned coin', async () => {
    const posts = [];
    const gp = {
      fetchWalletCoins: async () => [{ txid: 'ee'.repeat(32), index: 0, amount: 500000000n }],
      pickCoin: (coins) => coins[0],
      spendRequest: () => ({ txJsonString: '{}', options: { signInputs: [{ index: 1 }], covexReview: {} } }),
      spendBroadcastBody: () => ({ check_only: true, transaction: {} }),
      postJson: async (path, body) => { posts.push([path, body]); return path.includes('observe') ? { ok: true, body: {} } : { ok: true, body: body.check_only ? { checked: true, may_submit: true } : { transaction_id: 'ff'.repeat(32) } }; },
    };
    const wallet = { address: WALLET, signTransactionInputs: vi.fn(async () => ({ signatures: [] })) };
    const req = readFrameCall({ target: { covenantId: PARENT_ID }, entry: 'open', values: { n: '2' }, source: 'parent', stateFields: [{ name: 'n', type: 'int' }],
      outputs: [{ keep: true, rest: true, state: { n: '2' } }, { spawn: true, kas: '0.4', source: 'child' }] });
    const record = vi.fn(async () => ({ ok: true }));
    const out = await runFrameCall(req, { wallet, xonly: XONLY, compile, fetchImpl: fakeFetch(lineage), storage: memStore(), gp, record });
    expect(out.ok).toBe(true);
    await Promise.resolve(); await Promise.resolve();
    expect(record).toHaveBeenCalledWith({ genesisTxId: 'ff'.repeat(32), outpointIndex: 1, redeemHex: CHILD });
    expect(wallet.signTransactionInputs).toHaveBeenCalledTimes(1);
    expect(posts[0][1].check_only).toBe(true);
    expect(posts[1][1].check_only).toBeUndefined();
    expect(out.txid).toBe('ff'.repeat(32));
    expect(out.spawned[0]).toMatchObject({ tx_id: 'ff'.repeat(32), index: 1, address: addrOf(CHILD), redeem_hex: CHILD });
    expect(out.next).toMatchObject({ index: 0, redeem_hex: '51080200000000000000750000' });
  });
  it('sends nothing when the engine refuses', async () => {
    const posts = [];
    const gp = {
      fetchWalletCoins: async () => [{ txid: 'ee'.repeat(32), index: 0, amount: 500000000n }], pickCoin: (c) => c[0],
      spendRequest: () => ({ txJsonString: '{}', options: { signInputs: [{ index: 1 }], covexReview: {} } }), spendBroadcastBody: () => ({ check_only: true }),
      postJson: async (p, b) => { posts.push(b); return { ok: true, body: { checked: true, may_submit: false, reason: 'EvalFalse' } }; },
    };
    const req = readFrameCall({ target: { covenantId: PARENT_ID }, entry: 'open', values: { n: '1' }, source: 'parent', outputs: [{ to: WALLET, rest: true }] });
    const out = await runFrameCall(req, { wallet: { address: WALLET, signTransactionInputs: async () => ({}) }, xonly: XONLY, compile, fetchImpl: fakeFetch(lineage), storage: memStore(), gp });
    expect(out).toMatchObject({ ok: false, stage: 'refused' });
    expect(posts).toHaveLength(1);
  });
  it('needs a connected wallet', async () => {
    const req = readFrameCall({ target: { covenantId: PARENT_ID }, entry: 'open', source: 'parent', outputs: [{ to: WALLET, rest: true }] });
    expect(await runFrameCall(req, { wallet: {}, xonly: '', compile })).toMatchObject({ ok: false, stage: 'wallet' });
  });
});

describe('coins and scripts', () => {
  it('reads the script hash of a kaspa:p address and matches scripts to it', () => {
    expect(scriptHashOfAddress(addrOf(CHILD))).toBe(scriptHashOf(CHILD));
    expect(scriptHashOfAddress(WALLET)).toBe('');
    expect(redeemForCoin(addrOf(CHILD), ['zz', PARENT, CHILD])).toBe(CHILD);
  });
  it('reads a coin by address when Covex follows no id for it', async () => {
    const f = fakeFetch({ '/address/': [{ outpoint: { transactionId: TX, index: 2 }, utxoEntry: { amount: '40000000', blockDaaScore: '7', covenantId: PARENT_ID } }] });
    const c = await readFrameCoin({ address: addrOf(CHILD) }, { fetchImpl: f, storage: memStore() });
    expect(c).toMatchObject({ tx_id: TX, index: 2, value_sompi: 40000000, covenant_id: PARENT_ID, redeem_hex: '' });
  });
});
