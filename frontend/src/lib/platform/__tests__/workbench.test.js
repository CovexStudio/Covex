import { describe, it, expect } from 'vitest';
import { ctorParams, ctorArg, compileFacts, rootPlan, kasToSompi, buildRecord, parseEnum, ints } from '../workbench.js';
import { decodeCvx1, p2shSpkHex, hexToBytes } from '../codec.js';

describe('workbench', () => {
  it('reads constructor parameters from any contract signature', () => {
    expect(ctorParams('pragma x;\ncontract Box(byte[32] owner, int n , bool b) { }')).toEqual({ contract: 'Box', params: [{ name: 'owner', type: 'byte[32]' }, { name: 'n', type: 'int' }, { name: 'b', type: 'bool' }] });
    expect(ctorParams('nothing here').params).toEqual([]);
  });
  it('turns typed values into the compiler form', () => {
    expect(ctorArg({ name: 'n', type: 'int' }, '7')).toEqual({ kind: 'int', value: 7, data: 7 });
    expect(ctorArg({ name: 'b', type: 'bool' }, 'true')).toEqual({ kind: 'bool', value: true, data: true });
    expect(ctorArg({ name: 'k', type: 'byte[2]' }, '0x0aff').data).toEqual([10, 255]);
    expect(() => ctorArg({ name: 'k', type: 'byte[32]' }, 'ab')).toThrow(/32 bytes/);
    expect(() => ctorArg({ name: 'n', type: 'int' }, '1.5')).toThrow(/whole number/);
  });
  const body = {
    success: true,
    contract_name: 'T',
    script_hex: '6b0807000000000000006c51',
    abi: { contracts: { T: { compiled: { state_span: { offset: 1, len: 9 } }, entries: { go: {} }, runtime_state: { fields: [{ name: 'x', type: { kind: 'int' } }] } } } },
  };
  it('keeps the compile facts a root needs', () => {
    const f = compileFacts(body);
    expect(f.stateHex).toBe('080700000000000000');
    expect(f.spk).toBe(p2shSpkHex(hexToBytes(body.script_hex)));
    expect(f.address).toMatch(/^kaspa:/);
    expect(f.entries).toEqual(['go']);
    expect(() => compileFacts({ success: false, compiler_message: 'nope' })).toThrow(/nope/);
  });
  it('builds a genesis root plan named in CVX1', () => {
    const f = compileFacts(body);
    const p = rootPlan(f, 2, 50000000n);
    expect(p.outputs[0].covenant).toEqual({ genesis: true });
    expect(decodeCvx1(p.payload_hex)).toEqual([{ output: 0, contract: 2, stateHex: f.stateHex }]);
    expect(() => rootPlan(f, 0, 1000n)).toThrow(/0.2 KAS/);
  });
  it('parses amounts and declarations', () => {
    expect(kasToSompi('1.5')).toBe(150000000n);
    expect(kasToSompi('0.00000001')).toBe(1n);
    expect(() => kasToSompi('1,5')).toThrow();
    expect(parseEnum('0: Waiting\n1 = Playing')).toEqual({ 0: 'Waiting', 1: 'Playing' });
    expect(ints('0, 1 2')).toEqual([0, 1, 2]);
    const rec = buildRecord({ name: ' P ', summary: '', listed: true, contracts: [{ name: 'T', source: 's', ctorArgs: [] }], roots: [{ contract: 'T', txid: 'a', index: '0', covenant_id: 'b' }], kind: { enabled: true, slug: 'x-y', title: 'X', instance: 'T', fields: [{ key: 'v', label: 'V', from: 'value', format: 'kas' }, { key: '' }], phaseField: 'state:x', open: '0', live: '1', done: '2' } });
    expect(rec.name).toBe('P');
    expect(rec.kind.fields).toHaveLength(1);
    expect(rec.kind.phases).toEqual({ field: 'state:x', open: [0], live: [1], done: [2] });
  });
});

import { parseSteps } from '../workbench.js';
describe('steps anyone can run in the publish form', () => {
  const compiled = [{ name: 'Box', facts: { entryAbi: { expire: { dispatch_tag: 'aa', params: [] }, take: { dispatch_tag: 'bb', params: [{ name: 's', type: { kind: 'sig' } }] } } } }];
  const one = { contract: 'Box', entry: 'expire', args: [], when: [{ left: 'tip_daa', op: '>=', right: '10' }], outputs: [{ to: 'self', value: 'value - fee', state: {} }], budget: 20, fee: '100000' };
  it('reads an empty box as no steps and checks each rule', () => {
    expect(parseSteps('', compiled)).toEqual([]);
    expect(parseSteps(JSON.stringify([one]), compiled)[0].label).toBe('expire');
    expect(() => parseSteps('{', compiled)).toThrow(/JSON list/);
    expect(() => parseSteps(JSON.stringify([{ ...one, entry: 'take', args: ['x'] }]), compiled)).toThrow(/signature/);
  });
});

describe('attesters in the record', () => {
  it('normalizes declared attesters', () => {
    const rec = buildRecord({ name: 'n', contracts: [], roots: [], attesters: [{ label: 'signer-1', pubkey: '989C0B76CB563971FDC9BEF31EC06C3560F3249D6EE9E5D83C57625596E05F6F', source_url: '' }] });
    expect(rec.attesters[0].pubkey).toBe('989c0b76cb563971fdc9bef31ec06c3560f3249d6ee9e5d83c57625596e05f6f');
    expect(rec.attesters[0]).toMatchObject({ hash: 'blake2b256', message_field: 'message', signature_field: 'signature' });
    expect(buildRecord({ name: 'n', contracts: [], roots: [] }).attesters).toBeUndefined();
    const withUi = buildRecord({ name: 'n', contracts: [], roots: [], listed: false, ui: { entry: 'index.html', files: { 'index.html': { size: 1, sha256: 'ab'.repeat(32) } } }, cover: { sha256: 'cd'.repeat(32), type: 'image/png', size: 9, bytes: new Uint8Array(9) } });
    expect(withUi.listed).toBe(true);
    expect(withUi.ui.entry).toBe('index.html');
    expect(withUi.cover).toEqual({ sha256: 'cd'.repeat(32), type: 'image/png', size: 9 });
  });
});

import { importContract, importRoot } from '../workbench.js';
describe('bringing in a covenant made elsewhere', () => {
  const facts = { scriptHex: '51aaaa75', stateOffset: 1, stateLen: 2 };
  it('makes a contract row from its source and values', () => {
    const c = importContract({ source: 'contract Box(int a) {}', constructor_args: [{ kind: 'int', value: 1, data: 1 }] });
    expect(c.name).toBe('Box');
    expect(JSON.parse(c.json)).toHaveLength(1);
    expect(() => importContract({ source: '' })).toThrow(/no source/);
  });
  it('uses the open coin, with its later state when it moved', () => {
    expect(importRoot(facts, 'Box', { tx_id: 'ab'.repeat(32), index: 1, redeem_hex: '51aaaa75' }, 'cd'.repeat(32))).toEqual({ contract: 'Box', txid: 'ab'.repeat(32), index: 1, covenant_id: 'cd'.repeat(32) });
    expect(importRoot(facts, 'Box', { tx_id: 'ab'.repeat(32), index: 0, redeem_hex: '51bbbb75' }, 'cd'.repeat(32)).state_hex).toBe('bbbb');
    expect(() => importRoot(facts, 'Box', { tx_id: 'ab'.repeat(32), redeem_hex: '52bbbb75' }, 'cd'.repeat(32))).toThrow(/not a coin of this contract/);
    // Plain script coins (no covenant id) can be roots now, through the Claim step (owner t233).
    expect(importRoot(facts, 'Box', { tx_id: 'ab'.repeat(32), index: 2 }, '')).toEqual({ contract: 'Box', txid: 'ab'.repeat(32), index: 2, covenant_id: '' });
    expect(() => importRoot(facts, 'Box', { tx_id: 'ab'.repeat(32) }, 'zz')).toThrow(/covenant id/);
    expect(() => importRoot(facts, 'Box', { tx_id: 'ab'.repeat(32), unspent: false }, 'cd'.repeat(32))).toThrow(/no open coin/);
  });
});
