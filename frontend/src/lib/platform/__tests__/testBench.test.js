// grokbot3 CS-30: the Build test bench logic with a recorded engine.
import { describe, it, expect, vi } from 'vitest';
import FX from './covenantKit.fixtures.json';
import { schnorr } from '@noble/curves/secp256k1';
import {
  testKey, signWith, kasToSompi, kasText, ctorParamsOf, ctorText, ctorArgs, reasonText, newTest, runTest,
  testOutputs, exportBench, importBench, loadBench, saveBench, startState,
} from '../testBench.js';
import { contractOf, stateOfRedeem } from '../covenantKit.js';

function engine(handler) {
  const calls = [];
  const fetchImpl = vi.fn(async (url, init) => {
    const body = JSON.parse(init.body);
    calls.push({ url, body });
    return { status: 200, json: async () => handler(body, calls.length) };
  });
  return { fetchImpl, calls };
}

describe('test keys', () => {
  it('are stable, named, and really sign', () => {
    const a = testKey('Alice');
    expect(a.pubkey).toBe(testKey('alice').pubkey);
    expect(a.pubkey).not.toBe(testKey('bob').pubkey);
    const h = '9b'.repeat(32);
    const sig = signWith('alice', h);
    expect(sig).toMatch(/^[0-9a-f]{128}01$/);
    expect(schnorr.verify(sig.slice(0, 128), h, a.pubkey)).toBe(true);
    expect(() => testKey('no spaces')).toThrow();
  });
});

describe('amounts and starting values', () => {
  it('converts KAS', () => {
    expect(kasToSompi('1.5')).toBe(150000000n);
    expect(kasText(150000000n)).toBe('1.5');
    expect(() => kasToSompi('1,5')).toThrow();
  });
  it('reads constructor parameters and Build values', () => {
    expect(ctorParamsOf(FX.mix.source).map((p) => p.type)).toEqual(['bool', 'byte', 'byte[3]', 'pubkey', 'int']);
    expect(ctorText({ kind: 'bytes', value: [1, 2] })).toBe('0102');
    expect(ctorText({ kind: 'int', value: -5 })).toBe('-5');
    const args = ctorArgs(ctorParamsOf(FX.owned.source), { init_owner: 'key:alice', init_n: '4' });
    expect(Buffer.from(args[0].value).toString('hex')).toBe(testKey('alice').pubkey);
    expect(args[1]).toEqual({ kind: 'int', value: 4, data: 4 });
    expect(() => ctorArgs(ctorParamsOf(FX.owned.source), { init_owner: 'ab', init_n: '1' })).toThrow(/32 bytes/);
  });
});

describe('engine words', () => {
  it('are plain', () => {
    expect(reasonText('VerifyError')).toMatch(/require/);
    expect(reasonText('InvalidSigHashType(0)')).toMatch(/signature/);
    expect(reasonText('EarlyReturn')).toMatch(/stopped early/);
  });
});

describe('runTest', () => {
  it('runs an entry and compares with the expectation', async () => {
    const { fetchImpl, calls } = engine(() => ({ engineAccepted: false, reason: 'VerifyError' }));
    const t = { ...newTest('bump'), args: { by: '9', loud: 'true' }, expect: 'refuse' };
    const r = await runTest(t, { source: FX.box.source, ctor: FX.box.ctor, compiled: FX.box.compile, fetchImpl });
    expect(r.ok).toBe(true);
    expect(r.accepted).toBe(false);
    expect(calls).toHaveLength(1);
    expect(calls[0].body.witness_hex).toBe('0109010104953f31cf');
    expect(calls[0].body.outputs[0].redeem_hex).toBe(FX.box.compile.script_hex);
    expect(r.fee).toBeGreaterThan(0);
  });
  it('signs the simulated sighash with the chosen test key', async () => {
    const h = '9b963d801999aa660ab7477e8bedd1090f9a057496d2aad3fc9766ea0bb8e7d5';
    const { fetchImpl, calls } = engine((b) => (b.witness_hex ? { engineAccepted: true, reason: 'accepted' } : { sighashHex: h }));
    const t = { ...newTest('take'), args: { s: 'key:alice' } };
    const r = await runTest(t, { source: FX.owned.source, ctor: FX.owned.ctor, compiled: FX.owned.compile, fetchImpl });
    expect(calls).toHaveLength(2);
    expect(calls[0].body.witness_hex).toBeUndefined();
    const sig = calls[1].body.witness_hex.slice(2, 130);
    expect(schnorr.verify(sig, h, testKey('alice').pubkey)).toBe(true);
    expect(r.ok).toBe(true);
  });
  it('builds next state outputs from the compiled redeem', () => {
    const c = contractOf(FX.box.compile);
    const outs = testOutputs({ outputs: [{ kind: 'state', amount: '1', state: { count: '5', limit: '' } }] }, c, FX.box.compile.script_hex);
    expect(stateOfRedeem(c, outs[0].redeem_hex)).toEqual({ count: 5, limit: 10 });
    expect(outs[0].amount).toBe(100000000);
    expect(startState(FX.box.compile)).toEqual({ count: 3, limit: 10 });
  });
  it('refuses a test with no entry or no outputs', async () => {
    const { fetchImpl } = engine(() => ({}));
    await expect(runTest(newTest(''), { source: FX.box.source, ctor: [], compiled: FX.box.compile, fetchImpl })).rejects.toThrow(/Pick an entry/);
    await expect(runTest({ ...newTest('bump'), outputs: [] }, { source: FX.box.source, ctor: [], compiled: FX.box.compile, fetchImpl })).rejects.toThrow(/output/);
  });
});

describe('saving and files', () => {
  it('round trips through storage and a file', () => {
    const mem = new Map();
    const storage = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, v) };
    const bench = { keys: ['alice', 'dave'], start: { init_n: '2' }, tests: [newTest('take')] };
    saveBench('Owned', bench, storage);
    expect(loadBench('Owned', storage)).toEqual(bench);
    expect(loadBench('Other', storage).tests).toEqual([]);
    const back = importBench(exportBench('Owned', bench));
    expect(back.tests[0].entry).toBe('take');
    expect(() => importBench('{"x":1}')).toThrow(/tests file/);
  });
});
