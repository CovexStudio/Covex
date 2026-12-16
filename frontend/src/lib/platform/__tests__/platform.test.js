import { describe, it, expect, vi } from 'vitest';
import { num8, readNum8, decodeState, encodeState, bytesToHex, hexToBytes, encodeCvx1, decodeCvx1, verifyCvx1, redeemFor, p2shSpkHex, p2pkSpkHex } from '../codec.js';
import { checkBundle, manifestDigest, hasInlineScript, pathOk } from '../bundle.js';
import { parseRequest, startBridge, RATE_PER_SECOND } from '../bridge.js';
import { cleanPlan, chooseFunding, walletRequest, broadcastBody, summarize } from '../txSign.js';
import { kasText, durationText, daaText, fieldValue, phaseOf, summarize as summarizeKind } from '../kindView.js';
import { genesisCovenantId } from '../../gamePlay.js';

const ME = 'ab'.repeat(32);
const OTHER = 'cd'.repeat(32);
const TX = '11'.repeat(32);
const enc = (s) => new TextEncoder().encode(s);

describe('codec', () => {
  it('round trips 8 byte numbers including negatives', () => {
    for (const v of [0n, 1n, 255n, 100000000n, -5n, 9007199254740993n]) expect(readNum8(num8(v))).toBe(v);
  });
  const fields = [{ name: 'a', type: { kind: 'int' } }, { name: 'k', type: { kind: 'bytes', len: 32 } }, { name: 'f', type: { kind: 'bool' } }];
  it('encodes and decodes state with the compiler field list', () => {
    const hex = bytesToHex(encodeState(fields, { a: '42', k: ME, f: '1' }));
    expect(decodeState(fields, hex)).toEqual({ a: '42', k: ME, f: '1' });
  });
  it('refuses state with extra bytes', () => {
    const hex = bytesToHex(encodeState(fields, { a: '1', k: ME, f: '0' })) + '00';
    expect(() => decodeState(fields, hex)).toThrow();
  });
  it('verifies CVX1 entries against outputs', () => {
    const state = bytesToHex(encodeState(fields, { a: '7', k: ME, f: '0' }));
    const compiled = { code_prefix_hex: '51', code_suffix_hex: '75', state_len: state.length / 2 };
    const spk = p2shSpkHex(redeemFor(compiled, state));
    const entries = decodeCvx1(encodeCvx1([{ output: 0, contract: 0, stateHex: state }]));
    expect(verifyCvx1(entries, [spk], [compiled])[0].ok).toBe(true);
    expect(verifyCvx1(entries, ['aa20' + '00'.repeat(32) + '87'], [compiled])[0].ok).toBe(false);
    expect(decodeCvx1('00ff')).toBeNull();
  });
});

describe('site bundle checks', () => {
  it('accepts a plain site', () => {
    const files = { 'index.html': enc('<html><script src="app.js"></script></html>'), 'app.js': enc('1') };
    expect(checkBundle(files, 'index.html')).toEqual([]);
    expect(manifestDigest('index.html', files)).toMatch(/^[0-9a-f]{64}$/);
  });
  it('refuses inline scripts, handlers, outside links and bad paths', () => {
    expect(hasInlineScript('<script>alert(1)</script>')).toBe(true);
    expect(hasInlineScript('<script src="a.js"></script>')).toBe(false);
    const files = { 'index.html': enc('<img src="https://x.test/a.png" onerror="x()">'), 'run.exe': enc('x') };
    const p = checkBundle(files, 'index.html');
    expect(p.join(' ')).toMatch(/inline handlers/);
    expect(p.join(' ')).toMatch(/inside the bundle/);
    expect(p.join(' ')).toMatch(/not allowed/);
    expect(pathOk('../etc')).toBe(false);
    expect(pathOk('/abs')).toBe(false);
  });
  it('digest depends on content, not order', () => {
    const a = { 'b.js': enc('2'), 'a.html': enc('1') };
    const b = { 'a.html': enc('1'), 'b.js': enc('2') };
    expect(manifestDigest('a.html', a)).toBe(manifestDigest('a.html', b));
    expect(manifestDigest('a.html', { ...a, 'b.js': enc('3') })).not.toBe(manifestDigest('a.html', a));
  });
});

describe('bridge', () => {
  it('validates methods and params', () => {
    expect(parseRequest({ cvx: 1, id: 'a', method: 'chain.tip' }).ok).toBe(true);
    expect(parseRequest({ cvx: 1, id: 'a', method: 'eval' }).ok).toBe(false);
    expect(parseRequest({ cvx: 1, id: 'a', method: 'toString' }).ok).toBe(false);
    expect(parseRequest({ cvx: 1, id: 'a', method: 'chain.utxos', params: { address: 'x' } }).ok).toBe(false);
    expect(parseRequest({ cvx: 1, id: 'a', method: 'ui.download', params: { name: 'a.html', mime: 'text/html', base64: '' } }).ok).toBe(false);
    expect(parseRequest({ cvx: 1, id: 'a', method: 'ui.toast', params: { text: 'x'.repeat(70000) } }).ok).toBe(false);
  });
  function harness(handlers) {
    const listeners = [];
    const sent = [];
    const contentWindow = { postMessage: (m) => sent.push(m) };
    const win = { addEventListener: (_, fn) => listeners.push(fn), removeEventListener: () => {} };
    let t = 0;
    startBridge({ frame: { contentWindow }, handlers, win, now: () => t });
    const fire = async (data, source = contentWindow) => { for (const fn of listeners) await fn({ data, source }); };
    return { fire, sent, contentWindow, tick: (ms) => { t += ms; } };
  }
  it('answers only its own frame', async () => {
    const h = harness({ 'chain.tip': async () => ({ daa: '5' }) });
    await h.fire({ cvx: 1, id: 'x', method: 'chain.tip' }, {});
    expect(h.sent).toEqual([]);
    await h.fire({ cvx: 1, id: 'y', method: 'chain.tip' });
    expect(h.sent[0]).toEqual({ cvx: 1, id: 'y', ok: true, result: { daa: '5' } });
  });
  it('rate limits and reports handler errors', async () => {
    const h = harness({ 'chain.tip': async () => { throw new Error('nope'); } });
    for (let i = 0; i < RATE_PER_SECOND + 3; i += 1) await h.fire({ cvx: 1, id: `r${i}`, method: 'chain.tip' });
    expect(h.sent[0]).toMatchObject({ ok: false, error: 'nope' });
    expect(h.sent.at(-1).error).toMatch(/Too many/);
    h.tick(1500);
    await h.fire({ cvx: 1, id: 'z', method: 'wallet.address' });
    expect(h.sent.at(-1).error).toMatch(/not available/);
  });
});

function covInput(extra = {}) {
  const sig = '00' + '41' + '00'.repeat(65);
  return { previous_outpoint: { transaction_id: TX, index: 0 }, redeem_hex: '5175', signature_script_hex: sig, value_sompi: '100000000', compute_budget: 100, covenant_id: '22'.repeat(32), sig_slots: [{ param: 'sig', witness_offset: 2, signer: ME }], ...extra };
}

describe('host signing', () => {
  const coins = [{ txid: '33'.repeat(32), index: 1, amount: 500000000n, daa: '9' }, { txid: '44'.repeat(32), index: 0, amount: 30000000n, daa: '9' }];
  it('refuses slots for another key and filled slots', () => {
    expect(() => cleanPlan({ inputs: [covInput({ sig_slots: [{ witness_offset: 2, signer: OTHER }] })], outputs: [{ script_public_key_hex: p2pkSpkHex(ME), value_sompi: '1' }] }, ME)).toThrow(/another key/);
    expect(() => cleanPlan({ inputs: [covInput({ signature_script_hex: '0041' + '11'.repeat(65) })], outputs: [{ script_public_key_hex: '51', value_sompi: '1' }] }, ME)).toThrow(/empty/);
  });
  it('spends a covenant coin without wallet coins when it covers the fee', () => {
    const plan = cleanPlan({ entry: 'step', inputs: [covInput()], outputs: [{ script_public_key_hex: p2shSpkHex(hexToBytes('5175')), value_sompi: '80000000', covenant: { authorizing_input: 0, covenant_id: '22'.repeat(32) } }] }, ME);
    const f = chooseFunding(plan, coins);
    expect(f.coins).toEqual([]);
    const req = walletRequest(plan, f, ME);
    expect(req.options.signInputs).toEqual([{ index: 0, sighashType: 1, p2sh: true }]);
    const body = broadcastBody(plan, req, { signatures: [{ index: 0, signatureHex: 'ee'.repeat(64) }] });
    expect(body.transaction.inputs[0].signatureScript).toBe('0041' + 'ee'.repeat(64) + '01');
    expect(() => broadcastBody(plan, req, { signatures: [] })).toThrow(/without a wallet signature/);
  });
  it('funds a genesis output and binds the genesis id of the first funding coin', () => {
    const spk = p2shSpkHex(hexToBytes('5175'));
    const plan = cleanPlan({ inputs: [], outputs: [{ script_public_key_hex: spk, value_sompi: '200000000', covenant: { genesis: true } }, { script_public_key_hex: p2pkSpkHex(OTHER), value_sompi: '10000000' }] }, ME);
    const f = chooseFunding(plan, coins);
    expect(f.coins[0].txid).toBe('33'.repeat(32));
    expect(f.change > 0n).toBe(true);
    const req = walletRequest(plan, f, ME, { project: 'p' });
    const tx = JSON.parse(req.txJsonString);
    expect(tx.outputs[0].covenant).toEqual({ authorizingInput: 0, covenantId: genesisCovenantId('33'.repeat(32), 1, [[0, '200000000', spk]]) });
    expect(tx.outputs.at(-1).scriptPublicKey).toBe(`0000${p2pkSpkHex(ME)}`);
    const s = summarize(plan, f, ME);
    expect(s.toOthers).toBe(10000000n);
    expect(s.rows.map((r) => r.to)).toEqual(['a new covenant coin', 'another wallet', 'your wallet (change)']);
    const body = broadcastBody(plan, req, { signatures: [{ index: 0, signatureHex: 'aa'.repeat(64) }] }, { walletAddress: 'kaspa:q', checkOnly: true });
    expect(body.check_only).toBe(true);
    expect(body.source_addresses).toEqual(['kaspa:q']);
  });
  it('spawns a child covenant from a plan input', () => {
    const spk = p2shSpkHex(hexToBytes('5175'));
    const plan = cleanPlan({ inputs: [covInput()], outputs: [
      { script_public_key_hex: spk, value_sompi: '40000000', covenant: { authorizing_input: 0, covenant_id: '22'.repeat(32) } },
      { script_public_key_hex: spk, value_sompi: '30000000', covenant: { genesis: true, authorizing_input: 0 } },
    ] }, ME);
    expect(plan.genesis).toBe(0);
    const f = chooseFunding(plan, []);
    const req = walletRequest(plan, f, ME);
    const tx = JSON.parse(req.txJsonString);
    expect(tx.outputs[1].covenant).toEqual({ authorizingInput: 0, covenantId: genesisCovenantId(TX, 0, [[1, '30000000', spk]]) });
    expect(() => cleanPlan({ inputs: [], outputs: [{ script_public_key_hex: spk, value_sompi: '1', covenant: { genesis: true, authorizing_input: 3 } }] }, ME)).toThrow(/outside/);
  });
  it('says so when the wallet is short', () => {
    const plan = cleanPlan({ inputs: [], outputs: [{ script_public_key_hex: '51', value_sompi: '99900000000' }] }, ME);
    expect(() => chooseFunding(plan, coins)).toThrow(/enough KAS/);
  });
});

describe('kind view', () => {
  it('formats amounts, durations and DAA with UTC', () => {
    expect(kasText('150000000')).toBe('1.5 KAS');
    expect(durationText('36000')).toBe('1 h 0 min');
    expect(daaText('1000', { daa: '1000', at: Date.UTC(2026, 0, 2, 3, 4) })).toBe('DAA 1000 (about 2026-01-02 03:04 UTC)');
  });
  const project = {
    compiled: { G: { state_fields: [{ name: 'phase', type: { kind: 'int' } }, { name: 'stake', type: { kind: 'int' } }] } },
    record: { kind: { fields: [{ key: 'stake', label: 'Stake', from: 'state:stake', format: 'kas' }, { key: 'v', label: 'Value', from: 'value', format: 'kas' }], phases: { field: 'state:phase', open: [0], live: [1], done: [2] } } },
  };
  const st = (phase, stake) => bytesToHex(encodeState(project.compiled.G.state_fields, { phase, stake }));
  it('reads declared fields and phases from state', () => {
    const insts = [{ contract: 'G', state_hex: st(0, 100000000), value: '200000000', unspent: true }, { contract: 'G', state_hex: st(1, 1), unspent: true }, { contract: 'G', state_hex: st(0, 1), unspent: false }];
    const s = summarizeKind(project, insts, null);
    expect(s.counts).toEqual({ open: 1, live: 1, done: 1 });
    expect(s.open[0].fields).toEqual([{ label: 'Stake', text: '1 KAS' }, { label: 'Value', text: '2 KAS' }]);
    expect(phaseOf(project.record.kind, { phase: '9' }, { unspent: true })).toBeNull();
    expect(fieldValue({ key: 'x', from: 'state:missing', format: 'int' }, {}, {}, null).text).toBe('Unknown');
  });
});

describe('bridge: secrets and open steps', () => {
  it('checks labels and covenant ids', () => {
    expect(parseRequest({ cvx: 1, id: 'a', method: 'session.secret', params: { label: 'draw', create: true } }).ok).toBe(true);
    expect(parseRequest({ cvx: 1, id: 'a', method: 'session.reveal', params: { label: 'Bad Label' } }).ok).toBe(false);
    expect(parseRequest({ cvx: 1, id: 'a', method: 'steps.due', params: {} }).ok).toBe(true);
    expect(parseRequest({ cvx: 1, id: 'a', method: 'steps.run', params: { label: 'Close', covenant_id: 'ab'.repeat(32) } }).ok).toBe(true);
    expect(parseRequest({ cvx: 1, id: 'a', method: 'steps.run', params: { label: 'Close', covenant_id: 'xyz' } }).ok).toBe(false);
  });
});

describe('bridge: attestations', () => {
  it('checks labels, message length and signature shape', () => {
    expect(parseRequest({ cvx: 1, id: 'a', method: 'attest.list', params: { label: 'signer-1' } }).ok).toBe(true);
    expect(parseRequest({ cvx: 1, id: 'a', method: 'attest.verify', params: { label: 'signer-1', message: 'm', signature: 'ab'.repeat(64) } }).ok).toBe(true);
    expect(parseRequest({ cvx: 1, id: 'a', method: 'attest.verify', params: { label: 'signer-1', message: 'm', signature: 'ab' } }).ok).toBe(false);
    expect(parseRequest({ cvx: 1, id: 'a', method: 'attest.list', params: { label: '../x' } }).ok).toBe(false);
  });
});

import { readTx } from '../api.js';
describe('bridge: chain.tx', () => {
  const id = 'ab'.repeat(32);
  it('checks the txid', () => {
    expect(parseRequest({ cvx: 1, id: 'a', method: 'chain.tx', params: { txid: id } }).ok).toBe(true);
    expect(parseRequest({ cvx: 1, id: 'a', method: 'chain.tx', params: { txid: 'zz' } }).ok).toBe(false);
  });
  it('trims the public index answer to plain fields, inputs in order', async () => {
    const body = { transaction_id: id, is_accepted: true, block_time: 5, payload: '', inputs: [
      { index: 1, previous_outpoint_hash: 'CD'.repeat(32), previous_outpoint_index: '2', signature_script: '51', compute_budget: 3 },
      { index: 0, previous_outpoint_hash: 'ef'.repeat(32), previous_outpoint_index: '0', signature_script: '<script>', compute_budget: 0 },
    ], outputs: [{ index: 0, amount: 7, script_public_key: 'aa20' + '00'.repeat(32) + '87', covenant_id: 'EE'.repeat(32), covenant_authorizing_input: 0 }] };
    let url = '';
    const tx = await readTx(id.toUpperCase(), { fetchImpl: async (u) => { url = u; return { ok: true, json: async () => body }; } });
    expect(url).toBe(`https://api.kaspa.org/transactions/${id}?resolve_previous_outpoints=no`);
    expect(tx.inputs[0]).toEqual({ txid: 'ef'.repeat(32), index: 0, signature_script: '', compute_budget: 0 });
    expect(tx.inputs[1]).toMatchObject({ txid: 'cd'.repeat(32), index: 2, signature_script: '51' });
    expect(tx.outputs[0]).toMatchObject({ amount: '7', covenant_id: 'ee'.repeat(32), authorizing_input: 0 });
  });
  it('refuses an answer for another transaction and a bad id', async () => {
    await expect(readTx(id, { fetchImpl: async () => ({ ok: true, json: async () => ({ transaction_id: 'cd'.repeat(32) }) }) })).rejects.toThrow(/another/);
    await expect(readTx('12', { fetchImpl: async () => ({ ok: true }) })).rejects.toThrow(/64 hex/);
  });
});
