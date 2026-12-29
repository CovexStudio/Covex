import { describe, it, expect } from 'vitest';
import { transactionIdFor } from '../../../wallet/core/broadcast.js';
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
    const ok = async (b) => (b.check_only ? { ok: true, reply: { checked: true, may_submit: true } } : { ok: true, reply: { tx_id: transactionIdFor(b), submitted: true, accepted: true } });
    expect((await runStep(proj, rule, inst, { daa: '2000' }, ok)).txid).toBe(transactionIdFor(calls[0]));
  });
});

describe('precise timing and authorization of public steps', () => {
  const inst = { contract: 'Box', value: '50000000', state_hex: stateHex(1, 1000), txid: '11'.repeat(32), index: 2, covenant_id: '22'.repeat(32), unspent: true };
  const time = { ...rule, when: [{ left: 'tip_daa', op: '>=', right: 'coin_daa + 100' }] };
  const src = { ...project, record: { ...project.record, steps: [time] } };
  const tip = { daa: '1100', at: Date.now() };
  const state = decodeState(fields, inst.state_hex);
  it.each([undefined, null, '', '0', false, -1, 2 ** 54, '18446744073709551616'])('requires the selected coin’s DAA score, got %j', (daa) => {
    expect(isDue(time, { ...inst, daa }, state, tip)).toBe(false);
  });
  it('uses the specific transaction and output even when a sibling shares the covenant ID', () => {
    const map = new Map([[inst.covenant_id, 3], [inst.txid + ':0', 5], [inst.txid + ':2', 1001]]);
    expect(dueSteps(src, [{ ...inst, daa: '1' }], tip, map)).toEqual([]);
    map.set(inst.txid + ':2', 1000);
    expect(dueSteps(src, [inst], tip, map)).toHaveLength(1);
    map.delete(inst.txid + ':2');
    expect(dueSteps(src, [inst], tip, map)).toEqual([]);
  });
  it('rejects expired, future or missing tip readings and ignores unused timing inputs', () => {
    for (const bad of [null, { daa: '0' }, { ...tip, at: Date.now() - 180000 }, { ...tip, at: Date.now() + 60000 }, { ...tip, expiresAt: Date.now() - 100 }]) {
      expect(isDue({ ...rule, when: [{ left: 'tip_daa', op: '>=', right: '0' }] }, inst, state, bad)).toBe(false);
    }
    expect(isDue({ ...rule, when: [rule.when[0]] }, inst, state, null)).toBe(true);
    expect(isDue({ ...rule, when: [] }, inst, state, tip)).toBe(false);
    expect(isDue({ ...rule, when: [{ left: '1', op: '?', right: '2' }] }, inst, state, tip)).toBe(false);
  });
  it('preserves all effects or rejects the whole step', () => {
    for (const fields of [
      { when: Array(9).fill(rule.when[0]) }, { outputs: Array(9).fill(rule.outputs[0]) },
      { budget: '2.0' }, { fee: null }, { fee: -2 }, { lock_time: false }, { args: [null] },
      { outputs: [{ ...rule.outputs[0], state: { phase: '2' } }] },
      { outputs: [{ to: 'self', value: 'value - fee', state: Object.fromEntries(Array.from({ length: 33 }, (_, i) => ['n' + i, '1'])) }] },
    ]) expect(() => normalizeRule({ ...rule, ...fields }, project.compiled)).toThrow();
    for (const kind of ['sig', 'pubkey_sig', 'datasig']) {
      const byContract = { Box: { entries: { expire: { params: [{ type: { kind } }] } } } };
      expect(() => normalizeRule(rule, byContract)).toThrow(/signature/);
    }
  });
  it('refuses to spend a different amount or pay excess fees', () => {
    for (const value of ['value + 1', 'value - 1000000', '0']) {
      expect(() => keeperPlan(project, { ...rule, outputs: [{ ...rule.outputs[0], value }] }, inst, tip)).toThrow();
    }
    for (const value of [2 ** 54, null, '18446744073709551616']) expect(() => keeperPlan(project, rule, { ...inst, value }, tip)).toThrow();
    expect(() => keeperPlan(project, { ...rule, lock_time: '0 - 1' }, inst, tip)).toThrow();
    const plan = keeperPlan(project, rule, inst, tip);
    expect(() => keylessBody({ ...plan, lock_time: '9007199254740993' })).toThrow();
  });
  it('reports unresolved information without inferring it from a zero', () => {
    expect(() => keeperPlan(project, { ...rule, args: ['coin_daa'] }, inst, tip)).toThrow(/score/i);
    const plan = keeperPlan(project, { ...rule, args: ['value / state.phase'] }, inst, tip);
    expect(plan.inputs).toHaveLength(1);
  });
  it('cannot imply a successful spend from a partial response, expired check or mismatched receipt', async () => {
    for (const check of [{}, { checked: true }, { checked: true, may_submit: true, submitted: true }]) {
      const calls = [];
      await expect(runStep(src, rule, inst, tip, async b => { calls.push(b); return { ok: true, reply: check }; })).rejects.toThrow();
      expect(calls.map(b => b.check_only)).toEqual([true]);
    }
    const ok = { checked: true, may_submit: true };
    const t = { ...tip };
    let calls = 0;
    await expect(runStep(src, rule, inst, t, async () => {
      t.expiresAt = Date.now() - 1;
      calls++;
      return { ok: true, reply: ok };
    })).rejects.toThrow();
    expect(calls).toBe(1);
    for (const reply of [{ tx_id: 'bb'.repeat(32), accepted: true, submitted: true }, { accepted: true }, { submitted: true, tx_id: 'aa'.repeat(32) }]) {
      await expect(runStep(src, rule, inst, tip, async b => ({ ok: true, reply: b.check_only ? ok : reply }))).rejects.toThrow();
    }
  });
  it('does not even preflight a premature or already spent step', async () => {
    let calls = 0;
    const post = () => { calls++; };
    await expect(runStep(src, time, { ...inst, daa: '1001' }, tip, post)).rejects.toThrow();
    await expect(runStep(src, rule, { ...inst, unspent: false }, tip, post)).rejects.toThrow();
    expect(calls).toBe(0);
  });
});

// Preserve the fallback served by the public step planner. All values and
// scripts here are fixtures. Only construct a plan and a check-only body.
describe('public step DAA bounds', () => {
  const coin = { contract: 'Box', value: '50000000', state_hex: stateHex(1, 1000),
    txid: '11'.repeat(32), index: 0, covenant_id: '22'.repeat(32), unspent: true };
  const make = (statements, extra = {}) => 'contract Box(temporal start, int span) { ' +
    (extra.fields || '') + ' entry expire(int n) { ' + statements + ' } ' + (extra.methods || '') + ' }';
  function check(source, expected, override = {}) {
    const contracts = [{ name: 'Other', source: make('require(tx.daa >= 9000);') },
      { name: 'Box', source, ctor_args: [{value: '1050'}, {data: 15}] }];
    const plan = keeperPlan({ ...project, record: { contracts } }, { ...rule, ...override }, coin, { daa: '1300' });
    expect(plan.lock_time).toBe(String(expected));
    expect(plan.inputs).toHaveLength(1);
    expect(plan.inputs[0].sig_slots).toEqual([]);
    expect(plan.outputs).toEqual([{script_public_key_hex:p2pkSpkHex(OWNER),value_sompi:'49900000'}]);
    expect(BigInt(plan.outputs[0].value_sompi) + BigInt(rule.fee)).toBe(BigInt(coin.value));
    const body = keylessBody(plan, { checkOnly: true });
    expect(body.check_only).toBe(true);
    expect(body.transaction.lockTime).toBe(expected);
    expect(body.transaction.outputs[0].amount).toBe('49900000');
  }
  it.each([
    ['tx.daa >= 1000', 1000],
    ['1000 <= tx.daa', 1000],
    ['tx.daa > 1000', 1001],
    ['1000 < tx.daa', 1001],
    ['1000 < tx.daa && tx.daa >= 1100', 1100],
    ['tx.daa >= start + span * 2', 1080],
    ['tx.daa >= (start + span) / 3', 355],
    ['tx.daa >= 499999999999', 499999999999],
    ['tx.daa > 499999999999', 0],
    ['tx.daa >= 500000000000', 0],
    ['tx.daa >= 0 - 1', 0],
    ['tx.daa > unknown', 0],
    ['tx.daa >= 400 / 0', 0],
    ['tx.daa >= 1000 || n == 1', 0],
    ['tx.daa < 1000', 0],
    ['1000 >= tx.daa', 0],
  ])('handles %s', (expr, expected) => check(make('require(' + expr + ');'), expected));

  it('uses the largest direct lower bound and ignores calls and nested conditions', () => {
    check(make('require(120 < tx.daa && tx.daa >= 130); require(tx.daa > 132); if (n > 1) { require(tx.daa >= 140); }',
      {methods:'function other() { require(tx.daa >= 150); }'}),133);
    check(make('require(tx.daa >= 20); require(tx.daa > missing);'),0);
  });
  it('resolves decoded fields, constants and literal or state parameters', () => {
    check(make('require(tx.daa >= deadline + delta);', {fields:'int deadline = 0; int constant delta = span * 3;'}),1045);
    check(make('require(tx.daa > n);'), 1001, {args:['state.deadline']});
    check(make('require(tx.daa > n);'), 1201, {args:['1200']});
    check(make('n = 60; require(tx.daa > n);'), 0, {args:['1200']});
  });
  it('honors explicit zero and expressions over the inferred lock', () => {
    check(make('require(tx.daa > 1100);'), 0, {lock_time:'0'});
    check(make('require(tx.daa > 1100);'), 1020, {lock_time:'state.deadline + 20'});
  });
  it('leaves the default for absent, ambiguous and unrelated entries', () => {
    check('', 0);
    check(make('require(tx.daa >= 800);', {methods:'entry expire(int x) { require(tx.daa >= 801); }'}), 0);
    check(make('// require(tx.daa > 1);\n', {methods:'entry other() { require(tx.daa >= 801); }'}), 0);
    check(make('if (n == 0) { require(tx.daa >= 1122); }'), 0);
  });
});
