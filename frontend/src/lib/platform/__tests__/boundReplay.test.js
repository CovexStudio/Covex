import { describe, expect, it, vi } from 'vitest';
import { spawnSync } from 'node:child_process';
import process from 'node:process';
import { bytesToHex } from '@noble/hashes/utils';
import { sha256 } from '@noble/hashes/sha256';
import { contractOf, p2shLock } from '../covenantKit.js';
import { prepareTransition, replayTransition, transitionWire } from '../boundReplay.js';
import { testKey, reasonText, runTest, newTest, testOutputs } from '../testBench.js';
import { engineRun } from '../../../pages/studio-ide/ideTx.js';
import fx from './covenantKit.fixtures.json';
import { replayBytes, TX_CONTEXT, verifyTransaction } from '../../transactionScenario.js';

const id = 'ab'.repeat(32);
const key = '33'.repeat(32);
const pay = '20' + key + 'ac';
const successor = 'aa20' + '44'.repeat(32) + '87';
const plan = {
  entry: 'spend',
  contract: { entries: { spend: { params: [] } } },
  coin: { value_sompi: '100000000', covenant_id: id, redeem_hex: '5253935587', daa_score: '1' },
  outputs: [
    { value_sompi: '60000000', script_public_key_hex: pay },
    { value_sompi: '39900000', script_public_key_hex: successor, covenant: { authorizing_input: 0, covenant_id: id } },
  ],
};
const signedPlan = {
  ...plan, args: { sig: 'key:alice' },
  contract: { entries: { spend: { params: [{ name: 'sig', type: { kind: 'sig' } }] } } },
  coin: { ...plan.coin, redeem_hex: '20' + testKey('alice').pubkey + 'ac' },
  sequence: '17', lockTime: '777', payload: '12abcd', budget: '23',
};
const receipt = req => ({
  context: req.context, result: 'accepted', broadcast: false, trace: bytesToHex(sha256(transitionWire(req))),
  reason: null, fee: String(BigInt(req.amount) - req.outputs.reduce((sum,o) => sum + BigInt(o.value), 0n)),
  compute_mass: '200', storage_mass: '40', normalized_transient_mass: '80', fee_floor: '200', relay_issue: null,
});
const mock = fn => vi.fn(async (_url, init) => ({
  status: 200, ok: true, json: async () => fn(JSON.parse(init.body)),
}));

// Compare the two script versions under the same output constraint. The
// previous outputs, script version 0 and transaction IDs are all synthetic.
// No keys, RPC clients or submission paths are involved in this comparison.
const constrained = '00c3240000' + pay + '87'; // 0 OpTxOutputSpk <version + P2PK> OpEqual
const changedPay = '20' + '34' + key.slice(2) + 'ac';
const destinationPlan = output => ({
  ...plan, sequence: '17', lockTime: '777', payload: '12abcd', budget: '23',
  coin: { ...plan.coin, redeem_hex: constrained },
  outputs: [{ ...plan.outputs[0], script_public_key_hex: output }, plan.outputs[1]],
});
function legacyBody(output) {
  const input = { amount: '50000000', daa: '1', sequence: '17', sigops: 0, items: [] };
  return {
    context: TX_CONTEXT,
    transaction: {
      lock: '777',
      inputs: [{ ...input, redeem: '5253935587' }, { ...input, redeem: constrained }],
      outputs: [{ value: '99900000', output }],
    },
  };
}

function offlineVerdict(engine, mode, wire) {
  const v1 = mode === 'replay2-stdin';
  const r = spawnSync(engine, v1 ? [mode] : [mode, bytesToHex(wire)], {
    input: v1 ? Buffer.from(wire) : undefined, encoding: 'utf8', timeout: 5000, env: {},
  });
  if (r.error) throw r.error;
  // A malformed fixture, missing engine or process failure is never a
  // negative script verdict. Only this fixture's failed comparison qualifies.
  if (r.status === 0) {
    expect(r.stderr.trim()).toBe('');
    return 'accepted';
  }
  expect(r.status).toBe(1);
  expect(r.stderr).toMatch(/EvalFalse/);
  return 'rejected';
}

function scenarioEndpoint() {
  const endpoint = new URL(process.env.COVEX_FIXTURE_REPLAY_URL);
  if (endpoint.href !== 'http://127.0.0.1:58491/') throw new Error('Use the isolated fixture runner.');
  return new URL('/script/scenario', endpoint);
}
const localRequest = body => fetch(scenarioEndpoint(), {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  redirect: 'error', credentials: 'omit', cache: 'no-store', signal: AbortSignal.timeout(6000),
});

describe('B3 synthetic destination and previous-output context', () => {
  const native = !!(process.env.COVEX_TOCCATA_EXEC && process.env.COVEX_TOCCATA_REPLAY2);
  it.skipIf(!native).each([[pay, 'accepted'], [changedPay, 'rejected']])(
    'direct native v0 input 1 and v1 input 0 compare output 0 %s (%s)', (output, result) => {
      const { transaction } = legacyBody(output);
      const { req } = prepareTransition(destinationPlan(output));
      const v0 = index => offlineVerdict(process.env.COVEX_TOCCATA_EXEC, 'replay', replayBytes(transaction, null, index));
      expect(v0(0)).toBe('accepted');
      expect(v0(1)).toBe(result);
      expect(offlineVerdict(process.env.COVEX_TOCCATA_REPLAY2, 'replay2-stdin', transitionWire(req))).toBe(result);
    });

  it.skipIf(!process.env.COVEX_FIXTURE_REPLAY_URL).each([[pay, 'accepted'], [changedPay, 'rejected']])(
    'app and direct engines agree for v0 input 1 and v1 input 0 on output 0 %s (%s)', async (output, result) => {
      expect(native).toBe(true);
      const body = legacyBody(output);
      const response = await localRequest(body);
      expect(response.status).toBe(200);
      const reply = verifyTransaction(body, null, await response.json());
      expect(reply.inputs.map(({ index, result }) => [index, result])).toEqual([[0, 'accepted'], [1, result]]);
      for (const input of reply.inputs) {
        expect(input.result).toBe(offlineVerdict(process.env.COVEX_TOCCATA_EXEC, 'replay',
          replayBytes(body.transaction, null, input.index)));
      }
      const current = destinationPlan(output);
      const { req } = prepareTransition(current);
      const v1 = await replayTransition(current, { fetchImpl: (_, init) => localRequest(JSON.parse(init.body)) });
      expect(v1.accepted).toBe(result === 'accepted');
      expect(v1.reason).toBe(result === 'accepted' ? null : 'EvalFalse');
      expect(offlineVerdict(process.env.COVEX_TOCCATA_REPLAY2, 'replay2-stdin', transitionWire(req))).toBe(result);
    });

  it.skipIf(!process.env.COVEX_FIXTURE_REPLAY_URL)('rejects every missing v1 wire field before giving a verdict', async () => {
    const { req } = prepareTransition(destinationPlan(pay));
    for (const field of Object.keys(req)) {
      const incomplete = { ...req };
      delete incomplete[field];
      const response = await localRequest(incomplete);
      expect([400, 422], field).toContain(response.status);
      expect(await response.text(), field).not.toContain('"accepted"');
    }
  });

  it('refuses missing previous-output context on an observed coin before any scenario request', async () => {
    const transport = mock(receipt);
    for (const field of ['value_sompi', 'covenant_id', 'daa_score', 'redeem_hex']) {
      const current = destinationPlan(pay);
      current.coin.observed = true;
      delete current.coin[field];
      await expect(replayTransition(current, { fetchImpl: transport }), field).rejects.toThrow();
    }
    expect(transport).not.toHaveBeenCalled();
  });

  it('requires explicit budget, block score and binding flags in the encoded request', () => {
    const { req } = prepareTransition(destinationPlan(pay));
    for (const field of ['budget','daa','amount','sequence']) {
      expect(() => transitionWire({ ...req, [field]: null }), field).toThrow();
    }
    for (const bound of [undefined, null, 0, 'false']) {
      expect(() => transitionWire({ ...req, outputs: [{ ...req.outputs[0], bound }] })).toThrow();
    }
  });
});

describe('Bound transaction editor', () => {
  it('passes the destination, exact order, payload, time, sequence and output binding through the editor', async () => {
    const fetchImpl = mock(receipt);
    const compiled = fx.box.compile;
    const r = await engineRun({ compiled, entry: 'bump', args: { by: '1', loud: 'true' },
      coin: { ...plan.coin, redeem_hex: compiled.script_hex },
      outputs: [{ kind: 'address', to: key, amount: '0.2' },
        { kind: 'same', amount: '0.2' }, { kind: 'script', to: '51', amount: '0.599' }],
      sequence: '18446744073709551615', lockTime: '777', payload: '12abcd', budget: '23',
    }, { fetchImpl });
    expect(r.accepted).toBe(true);
    expect(r.fee).toBe(100000n);
    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toMatch(/\/script\/scenario$/);
    expect(JSON.parse(init.body)).toMatchObject({
      covenant: id, sequence: '18446744073709551615', lock: '777', payload: '12abcd', budget: 23,
      outputs: [{ output: pay, bound: false, value: '20000000' },
        { output: p2shLock(compiled.script_hex), bound: true, value: '20000000' },
        { output: '51', bound: false, value: '59900000' }],
    });
  });
  it('never sends a replacement coin or a payment for missing or unknown destinations', async () => {
    const fetchImpl = mock(receipt);
    for (const outputs of [[], [{ kind: 'urn', amount: '1' }], [{ kind: 'address', to: '', amount: '1' }]]) {
      await expect(engineRun({ compiled: fx.box.compile, entry: 'bump', coin: plan.coin, outputs }, { fetchImpl })).rejects.toThrow();
    }
    expect(fetchImpl).not.toHaveBeenCalled();
  });
  it.each([{ sequence: '2.1' }, { lockTime: '5e4' }, { budget: '501' }, { payload: 'ff0' },
    { coin: { ...plan.coin, value_sompi: '123' } }, { coin: { ...plan.coin, value_sompi: 2 ** 54 } },
    { coin: { ...plan.coin, covenant_id: 'dd' } }, { outputs: [] }, { args: { sig: '00'.repeat(65) } }])('refuses malformed inputs before replay %#', patch => {
    expect(() => prepareTransition({ ...signedPlan, ...patch })).toThrow();
  });
  it.each([{ result: 'unknown' }, { result: 'rejected', reason: null }, { fee: '0' }, { trace: '00' }, { broadcast: true },
    { storage_mass: '1.1' }, { context: 'other' }])('never counts a malformed response as a verdict %#', async patch => {
    await expect(replayTransition(plan, { fetchImpl: mock(req => ({ ...receipt(req), ...patch })) })).rejects.toThrow(/did not match/);
  });
  it('cancels the request without reporting a script failure', async () => {
    const controller = new AbortController();
    const run = replayTransition(plan, { signal: controller.signal, fetchImpl: () => new Promise(() => {}) });
    controller.abort(new Error('Closed'));
    await expect(run).rejects.toThrow('Closed');
  });
  it('keeps large monetary inputs exact', () => {
    const { req, fee } = prepareTransition({ ...plan, coin: { ...plan.coin, value_sompi: '10000000000000001' } });
    expect(req.amount).toBe('10000000000000001');
    expect(fee).toBe(10000000000000001n - 99900000n);
  });
  it('does not count transport failures as an expected negative test', async () => {
    const compiled = fx.box.compile;
    const t = { ...newTest('bump'), args: { by: '9', loud: 'true' }, expect: 'refuse' };
    const fetchImpl = mock(() => ({ engineAccepted: false, reason: 'Engine did not answer.' }));
    await expect(runTest(t, { source: fx.box.source, ctor: fx.box.ctor, compiled, fetchImpl })).rejects.toThrow(/answer/);
    expect(reasonText('not accepted')).toBe('not accepted');
    for (const o of [{ kind: 'script', amount: '1' }, { kind: 'same', amount: '90071992.54740993' }]) {
      expect(() => testOutputs({ outputs: [o] }, contractOf(compiled), compiled.script_hex)).toThrow();
    }
  });
  it.skipIf(!process.env.COVEX_TOCCATA_REPLAY2)('replays a test signature and rejects changed payments, bindings, payloads and witnesses in the native v1 engine', () => {
    const { req } = prepareTransition(signedPlan);
    const run = data => {
      const result = spawnSync(process.env.COVEX_TOCCATA_REPLAY2, ['replay2-stdin'], { input: Buffer.from(transitionWire(data)), encoding: 'utf8', timeout: 5000, env: {} });
      if (result.error) throw result.error;
      return [result.status, result.stderr.trim()];
    };
    expect(run(req)).toEqual([0, '']);
    const [a,b] = req.outputs;
    for (const patch of [{ witness: '' }, { outputs: [b,a] }, { outputs: [a,{ ...b, bound: false }] },
      { outputs: [{ ...a, value: '60000001' },b] }, { payload: '13' }, { lock: '778' }]) {
      const [code,message] = run({ ...req, ...patch });
      expect(code).toBe(1);
      expect(message).toMatch(/NullFail|Signature|InvalidStack|EmptyStack|EvalFalse/);
    }
  });
  it.skipIf(!process.env.COVEX_FIXTURE_REPLAY_URL)('compares browser and backend encodings over an isolated local connection', async () => {
    const endpoint = new URL(process.env.COVEX_FIXTURE_REPLAY_URL);
    if (endpoint.origin !== 'http://127.0.0.1:58491') throw new Error('Use the isolated fixture runner.');
    const fetchImpl = (_, init) => fetch(new URL('/script/scenario', endpoint), { ...init, redirect: 'error' });
    for (const current of [plan,signedPlan]) {
      const r = await replayTransition(current, { fetchImpl });
      expect(r.accepted).toBe(true);
      expect(r.fee).toBe(100000n);
      expect(Number(r.compute)).toBeGreaterThan(0);
    }
    const r = await replayTransition({ ...signedPlan, args: { sig: 'key:bob' } }, { fetchImpl });
    expect(r.accepted).toBe(false);
  });
});
