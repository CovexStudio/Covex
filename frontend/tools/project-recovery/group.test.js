import { existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { describe, it, expect } from 'vitest';
import { bytesToHex } from '@noble/hashes/utils';
import { example, exportProject, rule, simulationKeys } from '../../src/lib/logicProject.js';
import { buildProjectSpend, assembleSpend } from '../../src/lib/logicSpend.js';
import { encodeKaspaAddress } from '../../src/lib/multiparty/kaspaAddress.js';
import { previewSignPskt } from '../../src/wallet/ext/signPskt.js';
import { groupSpend, readGroupProject } from './group.js';

// Disposable local identities only. The network label belongs to the v1 project format.
const network = 'mainnet';
const keys = simulationKeys();
const address = role => encodeKaspaAddress(Buffer.from(keys.pub[role], 'hex'));
const recipient = address('b');
const answer = bytesToHex(new TextEncoder().encode('Covex public simulation example'));
const answers = { [rule('secret').value]: answer, ['sha256:' + rule('sha256').value]: answer };
function project(kind) {
  const p = example(kind, network);
  for (const actor of p.actors) actor.publicKey = keys.pub[actor.id];
  return p;
}
function sample() {
  const projects = [project('vault'), project('guarded'), project('custom')];
  projects[1].paths[1].rules = [rule('pay'), rule('sha256'), { type: 'minOutput', value: '295000000' },
    { type: 'maxOutput', value: '300000000' }, { ...rule('quorum'), who: ['c', 'd', 'a'] }];
  projects[2].paths[0].rules = [rule('time'), rule('delay'), rule('secret'), { type: 'approve', who: 'd' }];
  return projects;
}
function fixture(projects = sample(), branches = [0, 1, 0]) {
  const rows = projects.map((p, index) => ({
    source: exportProject(p), branch: branches[index] ?? 0, index, txid: '34'.repeat(32), amountSompi: '100000000',
  }));
  const coins = rows.map(({ txid, index, amountSompi, source }) => ({
    txid, index, amountSompi, version: 0, isCoinbase: false, covenantId: null,
    scriptHex: readGroupProject(source).program.lock, unspent: true, blockDaaScore: '100',
  }));
  const data = { network, coins, observation: {
    schema: 'covex.unspent.v1', tipHash: 'ab'.repeat(32), tipDaaScore: '110', synced: true, observedAtMs: Date.now(),
  } };
  const open = (dest = recipient, preimages = answers) => groupSpend(rows, JSON.stringify(data), dest, preimages);
  return { rows, coins, data, open };
}
function reply(plan, role) {
  const request = plan.request(keys.pub[role], plan.id);
  const { digests } = previewSignPskt(request);
  return { id: plan.id, signatures: digests.map(d => ({
    index: d.index, pubkeyHex: keys.pub[role], scheme: d.scheme, sighashType: d.sighashType,
    signatureHex: keys.sign(role, d.sighashHex).slice(0, 128),
  })) };
}
const add = (plan, role) => plan.merge(JSON.stringify(reply(plan, role)));
const finish = plan => add(add(add(plan, 'c'), 'a'), 'd');
const body = plan => plan.assemble(answers, plan.id);

describe('Independent typed project group', () => {
  it('rebuilds every project and only requests missing approvals on each exact input', () => {
    const { rows, data, open } = fixture();
    const p = open();
    expect(p.review.cost).toMatchObject({ total: '300000000', fee: '1388000', amount: '298612000' });
    expect(p.review.tx.lockTime).toBe(rule('time').value);
    expect(p.review.tx.inputs.map(i => i.sequence)).toEqual(['0', '0', rule('delay').value]);
    expect(p.review.legs.map(l => l.controls)).toEqual([['01'], ['01', ''], []]);
    expect(p.groups.map(g => g.minimum)).toEqual([2, 2, 1]);
    expect(() => p.request(keys.pub.a)).toThrow(/confirm/);
    const request = p.request(keys.pub.a, p.id);
    expect(request.options.signInputs.map(i => i.index)).toEqual([0, 1]);
    expect(JSON.stringify(request)).not.toContain(answer);
    expect(() => { request.review.tx.outputs[0].value = '1'; }).toThrow();
    const partial = add(add(p, 'c'), 'a');
    expect(partial.complete).toBe(false);
    expect(partial.request(keys.pub.d, partial.id).options.signInputs.map(i => i.index)).toEqual([2]);
    expect(() => body(partial)).toThrow(/approval/);
    expect(() => partial.partial()).toThrow(/confirm/);
    const file = JSON.stringify(partial.partial(partial.id));
    expect(file).not.toContain(answer);
    data.coins.reverse();
    data.coins[0] = Object.fromEntries(Object.entries(data.coins[0]).reverse());
    const full = add(open().merge(file), 'd');
    expect(full.complete).toBe(true);
    expect(full.count).toBe(5);
    expect(() => full.assemble(answers, '')).toThrow(/confirm/);
    expect(() => full.assemble({}, full.id)).toThrow(/preimage/);
    const tx = body(full);
    expect(tx.check_only).toBe(true);
    expect(tx.transaction.inputs).toHaveLength(3);
    expect(tx.transaction.inputs[1].signatureScript).toContain(answer);
    expect(tx.transaction.outputs[0].amount).toBe('298612000');
    rows[0].branch = 1;
    expect(() => open().merge(file)).toThrow(/review ID/);
  });

  it('agrees byte for byte with the existing single-input builder and assembler', () => {
    const vault = project('vault');
    const { open, coins } = fixture([vault]);
    const old = buildProjectSpend({ project: vault, network, branch: 0, coin: coins[0], recipient });
    const now = add(add(open(), 'c'), 'a');
    expect(old.tx).toEqual(now.review.tx);
    expect(old.digest).toBe(now.review.digests[0].sighashHex);
    const signatures = Object.fromEntries(now.partial(now.id).signatures.map(s => [
      s.pubkeyHex === keys.pub.c ? 'c' : 'a', s.signatureHex,
    ]));
    expect(body(now).transaction).toEqual(assembleSpend(old, signatures).transaction);
  });

  it('requires all required and threshold groups on the same input', () => {
    const vault = project('vault');
    vault.paths[0].rules.push({ type: 'approve', who: 'd' });
    const p = add(add(fixture([vault]).open(), 'b'), 'a');
    expect(p.wanted).toEqual([keys.pub.d]);
    expect(() => body(p)).toThrow(/approval/);
    expect(add(p, 'd').complete).toBe(true);
  });

  it('preserves exact values above the JS safe integer range and bounds totals', () => {
    const { rows, coins, open } = fixture([project('vault'), project('savings')], [0, 0]);
    rows[0].amountSompi = coins[0].amountSompi = '9007199254740993';
    const { total, amount, fee } = open().review.cost;
    expect(total).toBe('9007199354740993');
    expect(BigInt(amount) + BigInt(fee)).toBe(BigInt(total));
    rows[0].amountSompi = coins[0].amountSompi = '2100000000000000000';
    expect(() => open()).toThrow(/supply/);
    rows[0].amountSompi = coins[0].amountSompi = 10;
    expect(() => open()).toThrow();
  });

  it('respects compatible amount limits, a single-input fee ceiling and exact-payment restrictions', () => {
    const p = project('restricted');
    p.paths[0].rules[1].value = '199290000';
    expect(fixture([p, project('vault')], [0, 0]).open().review.cost.amount).toBe('199290000');
    p.paths[0].rules[1].value = '199000000';
    expect(() => fixture([p, project('vault')], [0, 0]).open()).toThrow(/too much/);
    const capped = project('savings');
    capped.paths[0].rules.push({ type: 'feeCap', value: '1000000' });
    expect(BigInt(fixture([capped]).open().review.cost.fee)).toBeLessThanOrEqual(1000000n);
    expect(() => fixture([capped, project('vault')], [0, 0]).open()).toThrow(/one input/);
    capped.paths[0].rules.at(-1).value = '50000';
    expect(() => fixture([capped]).open()).toThrow(/ceiling/);
    expect(() => fixture([project('guarded')]).open()).toThrow(/renewal/);
  });

  it('rejects a stale reply, duplicate, altered, unknown or mismatched approval atomically', () => {
    const p = fixture().open();
    const returned = reply(p, 'a');
    const file = JSON.stringify(returned);
    expect(() => p.merge(file).merge(file)).toThrow();
    const update = edit => {
      const row = structuredClone(returned);
      edit(row);
      expect(() => p.merge(JSON.stringify(row))).toThrow();
      expect(p.count).toBe(0);
    };
    update(r => { r.id = '0'.repeat(64); });
    update(r => { r.signatures[1].sighashType = 4; });
    update(r => { r.signatures[1].index = 2; });
    update(r => { r.signatures[1].pubkeyHex = keys.pub.c; });
    update(r => { r.signatures[1].scheme = 'ecdsa'; });
    update(r => { r.signatures[1].signatureHex = r.signatures[0].signatureHex; });
    update(r => { r.signatures[1].signatureHex = '00'.repeat(64); });
    update(r => { r.signatures.push(r.signatures[0]); });
    update(r => { r.extra = true; });
  });

  it('never promotes opaque, unsigned, analysis-only or wrongly supplied commitments', () => {
    const p = project('vault');
    expect(() => readGroupProject(exportProject({ ...p, analysisOnly: true }))).toThrow();
    expect(() => readGroupProject(exportProject({ ...p, raw: '51' }))).toThrow();
    expect(() => readGroupProject(exportProject({ ...p, witness: ['signature'] }))).toThrow();
    const unsigned = project('savings');
    unsigned.paths[0].rules = [rule('time')];
    expect(() => fixture([unsigned]).open()).toThrow(/signed/);
    const { open } = fixture();
    expect(() => open(address('d'))).toThrow(/participant/);
    expect(() => open(recipient, { ...answers, [rule('secret').value]: '00' })).toThrow(/preimage/);
    expect(() => open(keys.pub.a)).toThrow();
    expect(() => open('kaspatest:' + recipient.slice(6))).toThrow();
  });

  it.each([
    ['changed network', f => { f.data.network = 'testnet'; }],
    ['wrong outpoint', f => { f.coins[1].index++; }],
    ['repeated outpoint', f => { f.coins[1].index = 0; }],
    ['input repeated', f => { f.rows[1].index = 0; }],
    ['wrong amount', f => { f.coins[1].amountSompi = '100000001'; }],
    ['wrong lock', f => { f.coins[1].scriptHex = f.coins[0].scriptHex; }],
    ['coinbase', f => { f.coins[1].isCoinbase = true; }],
    ['missing binding', f => { delete f.coins[1].covenantId; }],
    ['coin with binding', f => { f.coins[1].covenantId = '11'.repeat(32); }],
    ['unknown field', f => { f.coins[1].funds = 0; }],
    ['unsupported version', f => { f.coins[1].version = 1; }],
    ['edited project', f => { f.rows[1].source = f.rows[1].source.replace('Alice', 'Other'); }],
    ['excess inputs', f => { while (f.rows.length < 9) f.rows.push(f.rows[0]); }],
  ])('refuses %s', (_name, update) => {
    const fixtureData = fixture();
    update(fixtureData);
    expect(() => fixtureData.open()).toThrow();
  });
});

// Same local replay2 wire layout as src/lib/partialRecovery.test.js, synthetic score 1.
const replay = process.env.COVEX_TOCCATA_REPLAY2 || '../backend/toccata-engine/target/debug/toccata-replay2';
function runInput(tx, index, prev) {
  const num = (value, size) => {
    const bytes = Buffer.alloc(8);
    bytes.writeBigUInt64LE(BigInt(value));
    return bytes.subarray(0, size);
  };
  const hex = h => Buffer.from(h, 'hex');
  const data = h => [num(h.length / 2, 4), hex(h)];
  const wire = Buffer.concat([
    num(tx.version, 2), num(tx.lockTime, 8), ...data(tx.payload), num(tx.inputs.length, 2),
    ...tx.inputs.flatMap((i, k) => {
      const coin = prev[k].utxo;
      return [
        hex(i.previousOutpoint.transactionId), num(i.previousOutpoint.index, 4), num(i.sequence, 8),
        num(i.sigOpCount, 1), num(1, 1), num(i.computeBudget, 2), ...data(i.signatureScript),
        num(coin.amount, 8), num(0, 2), ...data(coin.scriptPublicKey.slice(4)),
        num(1, 8), num(0, 1), num(0, 1),
      ];
    }),
    num(tx.outputs.length, 2),
    ...tx.outputs.flatMap(o => [num(o.amount, 8), num(0, 2), ...data(o.scriptPublicKey.scriptPublicKey), num(0, 1)]),
    num(index, 2),
  ]);
  const result = spawnSync(replay, ['replay2-stdin'], { input:wire, timeout:5000, stdio:'pipe', env:{} });
  if (result.error || ![0,1].includes(result.status) || /^replay |^hex length/.test(String(result.stderr))) throw Error('Could not run the local replay engine.');
  return result.status === 0;
}

it.skipIf(!existsSync(replay))('executes each input natively and detects output, branch, signature and preimage changes', () => {
  const p = finish(fixture().open());
  const tx = body(p).transaction;
  const run = (i, update = () => {}) => {
    const copy = structuredClone(tx);
    update(copy);
    return runInput(copy, i, p.review.tx.inputs);
  };
  for (const i of [0, 1, 2]) {
    expect(run(i)).toBe(true);
    expect(run(i, t => { t.outputs[0].amount = String(BigInt(t.outputs[0].amount) - 1n); })).toBe(false);
  }
  expect(run(0, t => {
    const input = t.inputs[0], script = input.signatureScript;
    input.signatureScript = script.slice(132, 264) + script.slice(0, 132) + script.slice(264);
  })).toBe(false);
  expect(run(0, t => {
    const input = t.inputs[0], script = input.signatureScript;
    input.signatureScript = script.slice(0, 264) + '00' + script.slice(266);
  })).toBe(false);
  for (const i of [1, 2]) expect(run(i, t => {
    const input = t.inputs[i];
    input.signatureScript = input.signatureScript.replace(answer, '00' + answer.slice(2));
  })).toBe(false);
});
