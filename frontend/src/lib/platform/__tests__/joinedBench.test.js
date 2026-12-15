// buildform G7: tests that spend 2 to 8 covenant inputs together, with a recorded engine.
import { describe, it, expect, vi } from 'vitest';
import FX from './covenantKit.fixtures.json';
import { newTest, newLeg, runTest, testLegs, signWith } from '../testBench.js';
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

describe('joined tests', () => {
  it('sends this coin and every extra input in one engine run', async () => {
    const { fetchImpl, calls } = engine(() => ({ engineAccepted: true, inputCount: 3, reason: 'accepted' }));
    const t = {
      ...newTest('bump'), args: { by: '1', loud: 'true' }, covenantId: 'ab'.repeat(32),
      inputs: [
        { ...newLeg('bump'), args: { by: '2', loud: 'false' }, amount: '2', covenantId: 'cd'.repeat(32) },
        { ...newLeg('bump'), kind: 'state', state: { count: '7' }, args: { by: '1', loud: 'true' }, amount: '0.5' },
      ],
    };
    const r = await runTest(t, { source: FX.box.source, ctor: FX.box.ctor, compiled: FX.box.compile, fetchImpl });
    expect(r.ok).toBe(true);
    expect(r.inputCount).toBe(3);
    expect(calls).toHaveLength(1);
    const b = calls[0].body;
    expect(b.extra_inputs).toBe(true);
    expect(b.covenant_id).toBe('ab'.repeat(32));
    expect(b.witness_hex).toMatch(/^[0-9a-f]+$/);
    expect(b.inputs).toHaveLength(2);
    expect(b.inputs[0]).toMatchObject({ amount: 200000000, redeem_hex: FX.box.compile.script_hex, covenant_id: 'cd'.repeat(32) });
    expect(b.inputs[1].covenant_id).toBe('04'.repeat(32));
    expect(stateOfRedeem(contractOf(FX.box.compile), b.inputs[1].redeem_hex)).toEqual({ count: 7, limit: 10 });
  });
  it('takes any script with a witness in hex', async () => {
    const c = contractOf(FX.box.compile);
    const legs = await testLegs({ inputs: [{ ...newLeg(), kind: 'raw', redeem: '51', witness: '00', amount: '1' }] }, { contract: c, redeem: FX.box.compile.script_hex });
    expect(legs).toEqual([{ amount: 100000000, redeem_hex: '51', witness_hex: '00', covenant_id: '04'.repeat(32) }]);
  });
  it('says plainly what is missing or not possible', async () => {
    const c = contractOf(FX.owned.compile);
    await expect(testLegs({ inputs: [{ ...newLeg(), kind: 'raw', redeem: 'zz', witness: '00' }] }, { contract: c, redeem: '' })).rejects.toThrow(/redeem script in hex/);
    await expect(testLegs({ inputs: [{ ...newLeg('take'), covenantId: 'abc' }] }, { contract: c, redeem: '' })).rejects.toThrow(/64 hex/);
    await expect(testLegs({ inputs: Array.from({ length: 8 }, () => newLeg()) }, { contract: c, redeem: '' })).rejects.toThrow(/at most 8 inputs/);
  });
  it('compiles another contract for its input', async () => {
    const { fetchImpl, calls } = engine(() => FX.box.compile);
    const c = contractOf(FX.owned.compile);
    const legs = await testLegs({ inputs: [{ ...newLeg('bump'), kind: 'source', source: FX.box.source, ctor: '{"init_count": 3, "init_limit": 10}', args: { by: '1', loud: 'true' } }] }, { contract: c, redeem: FX.owned.compile.script_hex, fetchImpl });
    expect(calls[0].url).toMatch(/\/compile$/);
    expect(calls[0].body.constructor_args.map((a) => a.data)).toEqual([3, 10]);
    await testLegs({ inputs: [{ ...newLeg('bump'), kind: 'source', source: FX.box.source, ctor: '[3, 10]', args: { by: '1', loud: 'true' } }] }, { contract: c, redeem: '', fetchImpl });
    expect(calls[1].body.constructor_args.map((a) => a.data)).toEqual([3, 10]);
    expect(legs[0].redeem_hex).toBe(FX.box.compile.script_hex);
    expect(legs[0].witness_hex).toMatch(/^[0-9a-f]+$/);
  });
  it('signs every input over its own hash in a second pass', async () => {
    const hashes = ['11'.repeat(32), '22'.repeat(32)];
    const { fetchImpl, calls } = engine((body) => (body.joined_sighash
      ? { success: true, joinedSighash: true, inputSighashes: hashes, lockTime: body.lock_time }
      : { engineAccepted: true, inputCount: 2, reason: 'accepted' }));
    const t = { ...newTest('take'), args: { s: 'key:alice' }, lockTime: '700', inputs: [{ ...newLeg('take'), args: { s: 'key:alice' } }] };
    const r = await runTest(t, { source: FX.owned.source, ctor: FX.owned.ctor, compiled: FX.owned.compile, fetchImpl });
    expect(r.ok).toBe(true);
    expect(calls).toHaveLength(2);
    expect(calls[0].body.joined_sighash).toBe(true);
    expect(calls[0].body.lock_time).toBe(700);
    expect(calls[0].body.witness_hex).toContain('00'.repeat(65));
    expect(calls[1].body.joined_sighash).toBeUndefined();
    expect(calls[1].body.lock_time).toBe(700);
    expect(calls[1].body.witness_hex).toContain(signWith('alice', hashes[0]));
    expect(calls[1].body.inputs[0].witness_hex).toContain(signWith('alice', hashes[1]));
    expect(r.sighashes).toEqual(hashes);
    expect(r.lockTime).toBe(700);
  });
  it('does not ask for hashes when nothing is signed', async () => {
    const { fetchImpl, calls } = engine(() => ({ engineAccepted: true, inputCount: 2, reason: 'accepted' }));
    const t = { ...newTest('bump'), args: { by: '1', loud: 'true' }, inputs: [{ ...newLeg('bump'), args: { by: '1', loud: 'true' } }] };
    await runTest(t, { source: FX.box.source, ctor: FX.box.ctor, compiled: FX.box.compile, fetchImpl });
    expect(calls).toHaveLength(1);
  });
  it('says so when the engine returns no hash for a signed run', async () => {
    const { fetchImpl } = engine(() => ({ success: false, reason: 'the multi-coin signature engine (toccata-joined) is not installed' }));
    const t = { ...newTest('take'), args: { s: 'key:alice' }, inputs: [{ ...newLeg('take'), args: { s: 'key:alice' } }] };
    await expect(runTest(t, { source: FX.owned.source, ctor: FX.owned.ctor, compiled: FX.owned.compile, fetchImpl })).rejects.toThrow(/signature|not installed/i);
  });
});
