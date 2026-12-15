import { describe, it, expect } from 'vitest';
import { evalExpr, normalizeRule, isDue, keeperPlan, keylessBody, entryScript } from '../keeper.js';
import { encodeState, bytesToHex, decodeCvx1, decodeState, p2pkSpkHex } from '../codec.js';

const fields = [{ name: 'phase', type: { kind: 'int' } }, { name: 'deadline', type: { kind: 'int' } }, { name: 'owner', type: { kind: 'fixed_bytes', len: 32 } }];
const OWNER = 'ab'.repeat(32);
const stateHex = (phase, deadline) => bytesToHex(encodeState(fields, { phase, deadline, owner: OWNER }));
const comp = { state_fields: fields, state_len: stateHex(0, 0).length / 2, code_prefix_hex: '51', code_suffix_hex: '75', entries: { expire: { dispatch_tag: 'aabbccdd', params: [{ name: 'n', type: { kind: 'int' } }] }, take: { dispatch_tag: '01020304', params: [{ name: 's', type: { kind: 'sig' } }] } } };
const project = { id: 'p', record: { contracts: [{ name: 'Box' }] }, compiled: { Box: comp } };
const rule = normalizeRule({ label: 'Close', contract: 'Box', entry: 'expire', args: ['state.phase + 1'], when: [{ left: 'state.phase', op: '==', right: '1' }, { left: 'tip_daa', op: '>=', right: 'state.deadline' }], outputs: [{ to: 'state.owner', value: 'value - fee' }], budget: 30, fee: '100000' }, project.compiled);

describe('step rules anyone can run', () => {
  it('evaluates expressions with BigInt and refuses unknown words', () => {
    expect(evalExpr('min(10, 3) * (2 + 1) - 4 % 3', { value: 0n, fee: 0n, tip_daa: 0n, coin_daa: 0n, state: {} })).toBe(8n);
    expect(evalExpr('value - fee', { value: 900n, fee: 100n, tip_daa: 0n, coin_daa: 0n, state: {} })).toBe(800n);
    expect(() => evalExpr('alert(1)', { state: {} })).toThrow();
    expect(() => evalExpr('1 / 0', { state: {} })).toThrow(/zero/);
  });
  it('refuses entries that need a signature and malformed rules', () => {
    expect(() => normalizeRule({ ...rule, entry: 'take', args: ['0'] }, project.compiled)).toThrow(/signature/);
    expect(() => normalizeRule({ ...rule, when: [] }, project.compiled)).toThrow(/condition/);
    expect(() => normalizeRule({ ...rule, outputs: [{ to: 'https://x', value: '1' }] }, project.compiled)).toThrow(/output/);
  });
  it('is due only when every condition holds', () => {
    const inst = { contract: 'Box', value: '50000000', state_hex: stateHex(1, 1000), unspent: true };
    expect(isDue(rule, inst, decodeState(fields, inst.state_hex), { daa: '999' })).toBe(false);
    expect(isDue(rule, inst, decodeState(fields, inst.state_hex), { daa: '1000' })).toBe(true);
    expect(isDue(rule, { ...inst, unspent: false }, decodeState(fields, inst.state_hex), { daa: '2000' })).toBe(false);
  });
  it('builds a keyless plan the covenant can judge', () => {
    const inst = { contract: 'Box', value: '50000000', state_hex: stateHex(1, 1000), txid: '11'.repeat(32), index: 0, covenant_id: '22'.repeat(32), unspent: true };
    const plan = keeperPlan(project, rule, inst, { daa: '1200' });
    expect(plan.outputs).toEqual([{ script_public_key_hex: p2pkSpkHex(OWNER), value_sompi: '49900000' }]);
    expect(plan.inputs[0].signature_script_hex).toBe(entryScript(comp.entries, 'expire', [2n], plan.inputs[0].redeem_hex));
    expect(plan.inputs[0].signature_script_hex.startsWith('080200000000000000')).toBe(true);
    const body = keylessBody(plan, { checkOnly: true });
    expect(body.check_only).toBe(true);
    expect(body.transaction.inputs[0].computeBudget).toBe(30);
  });
  it('keeps the coin with new state and names it in CVX1', () => {
    const r2 = normalizeRule({ contract: 'Box', entry: 'expire', args: ['0'], when: [{ left: 'state.phase', op: '==', right: '0' }], outputs: [{ to: 'self', value: 'value - fee', state: { phase: '1', deadline: 'tip_daa + 600' } }], budget: 30, fee: '100000' }, project.compiled);
    const inst = { contract: 'Box', value: '50000000', state_hex: stateHex(0, 0), txid: '11'.repeat(32), index: 0, covenant_id: '22'.repeat(32), unspent: true };
    const plan = keeperPlan(project, r2, inst, { daa: '5000' });
    expect(plan.outputs[0].covenant).toEqual({ authorizing_input: 0, covenant_id: '22'.repeat(32) });
    const [e] = decodeCvx1(plan.payload_hex);
    expect(decodeState(fields, e.stateHex)).toEqual({ phase: '1', deadline: '5600', owner: OWNER });
  });
});

import { dueSteps, runStep } from '../keeper.js';
describe('running due steps', () => {
  const inst = { contract: 'Box', value: '50000000', state_hex: stateHex(1, 1000), txid: '11'.repeat(32), index: 0, covenant_id: '22'.repeat(32), unspent: true };
  const proj = { ...project, record: { ...project.record, steps: [rule] } };
  it('lists only coins whose rules hold', () => {
    expect(dueSteps(proj, [inst], { daa: '10' })).toHaveLength(0);
    const due = dueSteps(proj, [inst, { ...inst, covenant_id: '33'.repeat(32), state_hex: stateHex(2, 0) }], { daa: '2000' });
    expect(due.map((d) => d.inst.covenant_id)).toEqual(['22'.repeat(32)]);
  });
  it('asks the engine first and stops when it refuses', async () => {
    const calls = [];
    const refuse = async (b) => { calls.push(b); return { ok: false, status: 400, reply: { message: 'script failed' } }; };
    await expect(runStep(proj, rule, inst, { daa: '2000' }, refuse)).rejects.toThrow(/refused/);
    expect(calls).toHaveLength(1);
    expect(calls[0].check_only).toBe(true);
    const ok = async (b) => (b.check_only ? { ok: true, reply: { checked: true, may_submit: true } } : { ok: true, reply: { tx_id: 'ff'.repeat(32) } });
    expect((await runStep(proj, rule, inst, { daa: '2000' }, ok)).txid).toBe('ff'.repeat(32));
  });
});
