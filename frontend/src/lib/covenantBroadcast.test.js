import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { p2shLockHex } from './kaspaScript.js';
import { driveRecord, recordFromCompile } from './covenantDriver.js';
import {
  COVENANT_BROADCAST_PATH,
  NOT_LIVE_REASON,
  classifyBroadcastAnswer,
  sendSignedCovenant,
  signedBroadcastBody,
} from './covenantBroadcast.js';

// Same Counter fixture as covenantDriver.test.js (pinned silverc 1548bbdd442ae3bc).
const COUNTER_HEX = '6b0807000000000000006c760445d62dba8763757882599f69757800a069757551676a68';
const COUNTER_ABI = {
  schema_version: 1,
  compiler_version: '0.1.0',
  structs: {},
  contracts: {
    Counter: {
      source_path: 'sil/Counter.sil',
      runtime_state: { source: 'State', fields: [{ name: 'count', type: { kind: 'int' } }] },
      entries: { bump: { dispatch_tag: '45d62dba', params: [{ name: 'by', type: { kind: 'int' } }] } },
      compiled: { state_span: { offset: 1, len: 9 } },
    },
  },
};
const ID = 'cd'.repeat(32);
const TX = 'ab'.repeat(32);
// A placeholder signature script. Nothing in this file signs.
const SIG = `41${'ee'.repeat(65)}`;

function bytesOf(hex) {
  return Uint8Array.from(hex.match(/../g), (p) => Number.parseInt(p, 16));
}

function handoff() {
  const made = recordFromCompile({ result: { script_hex: COUNTER_HEX, abi: COUNTER_ABI }, covenantId: ID });
  const record = made.record;
  const coin = {
    live: true,
    covenantId: ID,
    utxo: { txid: TX, index: 0, amountSompi: '100000000', scriptHex: p2shLockHex(bytesOf(record.redeemHex)) },
    revealedScript: record.redeemHex,
    amountSompi: '100000000',
  };
  const out = driveRecord({ record, coin, nextHex: '080800000000000000', feeSompi: '20000' });
  expect(out.handoff.handed).toBe(true);
  return out.handoff;
}

function walletSigned(h, mutate) {
  const tx = JSON.parse(h.request.txJsonString);
  tx.inputs[0].signatureScript = SIG;
  if (mutate) mutate(tx);
  return JSON.stringify(tx);
}

describe('covenant broadcast body', () => {
  it('keeps the binding, the compute budget, and the spent entry in the route shape', () => {
    const h = handoff();
    const made = signedBroadcastBody(h, walletSigned(h));
    expect(made.ok).toBe(true);
    expect(made.transactionId).toBe('');
    expect(made.signed).toBe(false);
    const { transaction, network } = made.body;
    expect(network).toBe('mainnet');
    expect(made.body).not.toHaveProperty('check_only');
    expect(transaction.version).toBe(1);
    const [input] = transaction.inputs;
    expect(input.previousOutpoint).toEqual({ transactionId: TX, index: 0 });
    expect(input.signatureScript).toBe(SIG);
    expect(input.sigOpCount).toBe(0);
    expect(input.computeBudget).toBe(h.sigopBudget);
    expect(input.utxo.amount).toBe('100000000');
    expect(input.utxo.covenantId).toBe(ID);
    expect(input.utxo.scriptPublicKey.version).toBe(0);
    expect(transaction.outputs).toHaveLength(1);
    expect(transaction.outputs[0].covenant).toEqual({ authorizingInput: 0, covenantId: ID });
    expect(transaction.outputs[0].amount).toBe(h.outputAmountSompi);
    expect(Object.keys(input).sort()).toEqual(['computeBudget', 'previousOutpoint', 'sequence', 'sigOpCount', 'signatureScript', 'utxo']);
    expect(Object.keys(transaction.outputs[0]).sort()).toEqual(['amount', 'covenant', 'scriptPublicKey']);
  });

  it('marks a check-only body', () => {
    const h = handoff();
    expect(signedBroadcastBody(h, walletSigned(h), { checkOnly: true }).body.check_only).toBe(true);
  });

  it('refuses an unsigned transaction', () => {
    const h = handoff();
    expect(signedBroadcastBody(h, h.request.txJsonString).ok).toBe(false);
  });

  it('refuses any change other than the signature script', () => {
    const h = handoff();
    const changes = [
      (tx) => { tx.outputs[0].value = '1'; },
      (tx) => { tx.outputs[0].covenant.covenantId = 'ef'.repeat(32); },
      (tx) => { delete tx.outputs[0].covenant; },
      (tx) => { tx.inputs[0].sigOpCount = 1; },
      (tx) => { tx.inputs[0].computeBudget = 99; },
      (tx) => { tx.extra_inputs = true; },
      (tx) => { tx.outputs.push({ ...tx.outputs[0] }); },
      (tx) => { tx.inputs[0].index = 1; },
    ];
    for (const change of changes) {
      expect(signedBroadcastBody(h, walletSigned(h, change)).ok).toBe(false);
    }
  });

  it('refuses without a handed request', () => {
    expect(signedBroadcastBody(null, '{}').ok).toBe(false);
    expect(signedBroadcastBody({ handed: false }, '{}').ok).toBe(false);
  });
});

describe('the node answer', () => {
  it('names a transaction id only when the node accepted it', () => {
    const id = '12'.repeat(32);
    const ok = classifyBroadcastAnswer(200, { submitted: true, accepted: true, transaction_id: id });
    expect(ok).toEqual(expect.objectContaining({ outcome: 'accepted', accepted: true, transactionId: id, refetch: false }));
    const rejected = classifyBroadcastAnswer(400, { submitted: true, accepted: false, transaction_id: id, reason: 'fees under the required amount' });
    expect(rejected.outcome).toBe('rejected');
    expect(rejected.transactionId).toBe('');
    expect(rejected.reason).toContain('fees under the required amount');
  });

  it('asks for a fresh read on contention or an unknown outcome', () => {
    expect(classifyBroadcastAnswer(409, { submitted: true, accepted: false, contention: true })).toEqual(expect.objectContaining({ outcome: 'contention', refetch: true, transactionId: '' }));
    expect(classifyBroadcastAnswer(504, { submitted: true, unknown: true, transaction_id: '12'.repeat(32) })).toEqual(expect.objectContaining({ outcome: 'unknown', refetch: true, transactionId: '' }));
    expect(classifyBroadcastAnswer(200, { submitted: true, accepted: true })).toEqual(expect.objectContaining({ outcome: 'unknown', transactionId: '' }));
  });

  it('reads refusals, an absent route, and a check', () => {
    expect(classifyBroadcastAnswer(422, { stage: 'check', reason: 'input 0 fails its script' }).outcome).toBe('refused');
    expect(classifyBroadcastAnswer(503, { stage: 'disabled' }).outcome).toBe('unavailable');
    expect(classifyBroadcastAnswer(404, null)).toEqual(expect.objectContaining({ outcome: 'unavailable', reason: NOT_LIVE_REASON, submitted: false }));
    expect(classifyBroadcastAnswer(200, { may_submit: true, transaction_id: '12'.repeat(32) }, { checkOnly: true })).toEqual(expect.objectContaining({ outcome: 'unknown', transactionId: '', submitted: false }));
    expect(classifyBroadcastAnswer(200, { checked:true, may_submit:true, accepted:false, submitted:false, transaction_id:null }, {checkOnly:true})).toMatchObject({outcome:'checked', transactionId:'', submitted:false});
    expect(classifyBroadcastAnswer(422, { may_submit: false }, { checkOnly: true }).outcome).toBe('refused');
  });
});

describe('sending', () => {
  it('posts only to the covenant route', async () => {
    const h = handoff();
    const calls = [];
    const fetchImpl = async (url, init) => {
      calls.push({ url, init });
      return { status: 404, json: async () => ({}) };
    };
    const out = await sendSignedCovenant(signedBroadcastBody(h, walletSigned(h), { checkOnly: true }), { fetchImpl });
    expect(calls).toHaveLength(1);
    expect(calls[0].url.endsWith(COVENANT_BROADCAST_PATH)).toBe(true);
    expect(calls[0].init.method).toBe('POST');
    expect(JSON.parse(calls[0].init.body).transaction.outputs[0].covenant.covenantId).toBe(ID);
    expect(out.outcome).toBe('unavailable');
  });

  it('does not post a refused body', async () => {
    let called = false;
    const out = await sendSignedCovenant({ ok: false, reason: 'no' }, { fetchImpl: async () => { called = true; } });
    expect(called).toBe(false);
    expect(out.outcome).toBe('refused');
    const h = handoff();
    const made = signedBroadcastBody(h, walletSigned(h));
    const out2 = await sendSignedCovenant({ ...made, body: { ...made.body, extra_inputs: true } }, { fetchImpl: async () => { called = true; } });
    expect(called).toBe(false);
    expect(out2.outcome).toBe('refused');
  });

  it('treats a lost request as an unknown outcome', async () => {
    const h = handoff();
    const out = await sendSignedCovenant(signedBroadcastBody(h, walletSigned(h)), { fetchImpl: async () => { throw new Error('offline'); } });
    expect(out).toEqual(expect.objectContaining({ outcome: 'unknown', refetch: true, transactionId: '' }));
  });

  it('does not import a signer or another relay', () => {
    const src = readFileSync(fileURLToPath(new URL('./covenantBroadcast.js', import.meta.url)), 'utf8');
    const code = src.split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');
    expect(code).not.toMatch(/signPskt|schnorr|window\.kasware|broadcastTransaction|api\.kaspa\.org|muxFamily|cushionMarket|privateKey/);
    expect(code).not.toMatch(/apiUrl\(['"`]\/broadcast/);
    expect(code).not.toMatch(/extra_inputs/);
  });
});

describe('A5 · legacy handoff cannot override contrary evidence', () => {
  const validCheck = {checked:true, may_submit:true, submitted:false, accepted:false};
  for (const invalid of [{checked:false},{error:'refused'},{accepted:true},{success:false},{submitted:true},{unknown:true}]) {
    it('declines a conflicting check '+JSON.stringify(invalid),()=>{
      expect(classifyBroadcastAnswer(200,{...validCheck,...invalid},{checkOnly:true}).outcome).not.toBe('checked');
    });
  }
  it('keeps contradictory node acknowledgement uncertain',()=>{
    for (const extra of [{pending:true},{status:'failed'},{is_accepted:false},{unknown:true},{reason:'rejected'},{error:'error'},{txid:'aa'.repeat(32)},{checked:false},{success:false}]) {
      const out = classifyBroadcastAnswer(200,{submitted:true,accepted:true,transaction_id:ID,...extra});
      expect(out.outcome).toBe('unknown');
      expect(out.accepted).toBe(false);
    }
  });
  it('does not interpret an empty response after dispatch as a refusal',()=>{
    expect(classifyBroadcastAnswer(200,{}).outcome).toBe('unknown');
  });
});

describe('A5 · legacy checks share the guarded relay', () => {
  it.each([
    [504,{unknown:true}],
    [404,{submitted:true,accepted:true,transaction_id:ID}],
    [200,{checked:true,may_submit:true,txId:ID}],
  ])('does not call an ambiguous check a refusal or a success (%s)',(status,body)=>{
    expect(classifyBroadcastAnswer(status,body,{checkOnly:true})).toMatchObject({outcome:'unknown',refetch:true});
  });
  it('includes the local lookup ID after a contradictory check and blocks a second POST', async()=>{
    const h = handoff();
    const made = signedBroadcastBody(h, walletSigned(h), {checkOnly:true});
    made.body.transaction.inputs[0].previousOutpoint.index = 72;
    let calls = 0;
    const fetchImpl = async () => {
      calls++;
      return new Response(JSON.stringify({unknown:true}),{status:504});
    };
    const first = await sendSignedCovenant(made,{fetchImpl});
    expect(first).toMatchObject({outcome:'unknown',lookupId:expect.stringMatching(/^[0-9a-f]{64}$/)});
    delete made.body.check_only;
    await expect(sendSignedCovenant(made,{fetchImpl})).resolves.toMatchObject({outcome:'unknown',lookupId:first.lookupId});
    expect(calls).toBe(1);
  });
});
