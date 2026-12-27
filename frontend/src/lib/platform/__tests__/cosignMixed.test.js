// Two different compiled contracts, two explicit fee inputs, two recipients.
// Every identity and outpoint is synthetic. No network or provider access.
import { expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { schnorr, secp256k1 } from '@noble/curves/secp256k1';
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex } from '@noble/hashes/utils';
import { contractOf, planInput, p2pkLock, push, scriptNum } from '../covenantKit.js';
import { prepareCosignPlan } from '../advancedSpend.js';
import { readSpendFile, readSpendPlan } from '../spendImport.js';
import { transactionIdFor } from '../../../wallet/core/broadcast.js';
import { cosignHandlers, openPartial } from '../cosign.js';
import { canonical, partialId, readPartial, toPortable } from '../partialSpend.js';
import { p2shSpkHex, hexToBytes } from '../codec.js';
import { signingRequestFile, importSignatureReply, signatureReplyFile } from '../cosignExchange.js';
import { signMine } from '../cosign.js';
import { cosignBody, inspectCosign, verifyCosignCoins } from '../cosignReview.js';
import { signPsktWithKey } from '../../../wallet/ext/signPskt.js';
import { addressFromScriptHex } from '../../../wallet/core/txReview.js';
import { localCoins, planRows, nodeRow } from './cosignNode.fixture.js';
import { samplePartial, sampleObservation } from '../../partialRecovery.fixture.js';
import { reviewPartial } from '../../partialRecovery.js';
import fixtures from './cosign.fixtures.json';

const identity = role => sha256(new TextEncoder().encode('covex test key:' + role));
const pub = role => bytesToHex(schnorr.getPublicKey(identity(role)));
const compressed = role => bytesToHex(secp256k1.getPublicKey(identity(role), true));
const address = role => addressFromScriptHex(p2pkLock(pub(role)));

function mixed(inputs) {
  function contract(name, index, entry, signers) {
    const fx = fixtures[name];
    const c = contractOf(fx, name);
    const input = planInput(c, {
      txid:'11'.repeat(32), index, value:'1000000000', redeem_hex:fx.script_hex, daa_score:'10',
    }, entry, {}, { budget:60 });
    input.sig_slots = input.sig_slots.map(s => ({ ...s, ...signers[s.param] }));
    return input;
  }
  const plan = {
    inputs:inputs || [
      contract('Escrow', 0, 'release', { sb:{ signer:pub('buyer') }, ss:{ signer:pub('seller') } }),
      contract('EcdsaLock', 1, 'spend', { se:{ signer:compressed('dave'), scheme:'ecdsa' }, so:{ signer:pub('erin') } }),
    ],
    outputs:['seller','erin'].map(role => ({ script_public_key_hex:p2pkLock(pub(role)), value_sompi:'999500000' })),
  };
  const funding = [0,1].map(index => ({ txid:'22'.repeat(32), index, amount:900000n, daa:'5', address:address('buyer') }));
  const rows = [...planRows(plan), ...funding.map(c => nodeRow(c.txid,c.index,p2pkLock(pub('buyer')),c.amount))];
  const approvals = [];
  const handlers = role => cosignHandlers({
    me:() => ({ address:address(role), xonly:pub(role) }),
    ask:async summary => { approvals.push({ role, fee:summary.networkFee, story:summary.story }); return true; },
    getWallet:() => ({
      async signTransactionInputs(txJsonString, signInputs) {
        const approval = approvals.findLast(a => a.role === role);
        expect(approval.role).toBe(role);
        approval.inputs = signInputs;
        return signPsktWithKey({ txJsonString, options:{ signInputs }, privateKey:identity(role) }).signedJson;
      },
    }),
    getProject:() => ({ id:'fixture', compiled:fixtures }),
    fetchCoins:async () => funding,
    fetchImpl:localCoins(rows),
  });
  return { handlers, plan, approvals, rows };
}

async function assemble() {
  const { handlers, plan, approvals } = mixed();
  let step = await handlers('buyer')['tx.partial']({ plan });
  for (const role of ['seller','dave','erin']) step = await handlers(role)['tx.cosign']({ partial:step.partial });
  const result = await handlers('buyer')['tx.complete']({ partial:step.partial, check_only:true });
  return { approvals, result, read:await openPartial(step.partial) };
}

it('tops up a positive but insufficient contract surplus with two wallet coins and reviews every signer', async () => {
  const { approvals, result, read } = await assemble();
  expect(approvals.map(a => a.inputs.map(i => i.index))).toEqual([[0,2,3],[0],[1],[1]]);
  expect(approvals[2].inputs).toEqual([{ index:1, sighashType:1, scheme:'ecdsa', p2sh:true }]);
  expect(approvals[0].inputs[1].p2sh).toBeUndefined();
  expect(approvals.every(a => a.fee === 2800000n)).toBe(true);
  expect(approvals[0].story.join(' ')).toMatch(/release rule of Escrow/);
  expect(approvals[0].story.join(' ')).toMatch(/spend rule of EcdsaLock/);
  expect(read.complete).toBe(true);
  expect(result.body.check_only).toBe(true);
  expect(result.body.transaction.outputs).toHaveLength(2);
  expect(result.body.source_addresses).toEqual(['','',address('buyer'),address('buyer')]);
  const finalShape = inspectCosign(read, result.body.transaction);
  expect(finalShape.mass).toBe(inspectCosign(read).mass);
  expect(finalShape.fee).toBe(2800000n);
});

// Synthetic non-coinbase fixtures. Backend replay_blob_v2 byte order.
const replay = process.env.COVEX_TOCCATA_REPLAY2 || '../backend/toccata-engine/target/debug/toccata-replay2';
function runInput(tx, prev, index) {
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
        num(coin.blockDaaScore, 8), num(0, 1), num(coin.covenantId ? 1 : 0, 1),
        ...(coin.covenantId ? [hex(coin.covenantId)] : []),
      ];
    }),
    num(tx.outputs.length, 2),
    ...tx.outputs.flatMap(o => [num(o.amount, 8), num(0, 2), ...data(o.scriptPublicKey.scriptPublicKey),
      num(o.covenant ? 1 : 0, 1), ...(o.covenant ? [num(o.covenant.authorizingInput, 2), hex(o.covenant.covenantId)] : [])]),
    num(index, 2),
  ]);
  const result = spawnSync(replay, ['replay2-stdin'], { input:wire, timeout:5000, stdio:'pipe', env:{} });
  if (result.error || ![0,1].includes(result.status)) throw Error('Could not run the local replay engine.');
  return result.status === 0;
}

it.skipIf(!existsSync(replay))('executes all four signed inputs and rejects a one-sompi change in the local VM', async () => {
  const { result, read } = await assemble();
  const tx = result.body.transaction;
  const prev = read.u.tx.inputs;
  for (const index of [0,1,2,3]) expect(runInput(tx, prev, index)).toBe(true);
  tx.outputs[1].amount = String(BigInt(tx.outputs[1].amount) - 1n);
  for (const index of [0,1,2,3]) expect(runInput(tx, prev, index)).toBe(false);
});

// One participant controls two independent custom P2SH locks and one standard
// fee coin. The fourth input is a separate payer's standard fee coin.
function multiOwner(hashType = 1) {
  const role = 'mixed-owner';
  const redeem = [p2pkLock(pub(role)), '21' + compressed(role) + 'ab'];
  const inputs = [0,1,2,3].map(index => {
    const lock = index < 2 ? p2shSpkHex(hexToBytes(redeem[index])) : p2pkLock(pub(index === 2 ? role : 'payer'));
    return {
      transactionId:'55'.repeat(32), index, sigOpCount:0, sequence:'0', computeBudget:index < 2 ? 60 : 10,
      signatureScript:index < 2 ? '41' + '00'.repeat(65) + (index ? '23':'22') + redeem[index] : '',
      utxo:{ address:addressFromScriptHex(lock), amount:'100000000', scriptPublicKey:'0000' + lock,
        blockDaaScore:'5', isCoinbase:false, covenantId:null },
    };
  });
  const slots = inputs.map((_, input) => ({
    input, by:'key', offset:input < 2 ? 1 : null, param:'signature', scheme:input === 1 ? 'ecdsa':'schnorr',
    signer:input === 1 ? compressed(role):pub(input === 3 ? 'payer':role), sighash:input === 1 ? hashType:1,
  }));
  const outputs = ['buyer','seller'].map(name => ({ value:'198500000', scriptPublicKey:'0000' + p2pkLock(pub(name)) }));
  const tx = { version:1, inputs, outputs, lockTime:'0', subnetworkId:'00'.repeat(20), gas:'0', payload:'' };
  const unsigned = canonical({ v:1, network:'mainnet', tx, slots, plan_inputs:2, need:[], meta:{} });
  const rows = inputs.map(i => nodeRow(i.transactionId,i.index,i.utxo.scriptPublicKey.slice(4),i.utxo.amount));
  return { read:readPartial({ covex_partial:1, unsigned, id:partialId(unsigned), sigs:{} }), rows, role };
}

async function exchange() {
  const { read, rows, role } = multiOwner();
  const request = signingRequestFile(read, pub(role));
  expect(request.options.signInputs).toEqual([
    { index:0, sighashType:1, p2sh:true },
    { index:1, sighashType:1, scheme:'ecdsa', p2sh:true },
    { index:2, sighashType:1 },
  ]);
  let accepted = false;
  const signed = await signMine(read, {
    xonly:pub(role), fetchImpl:localCoins(rows),
    ask:async summary => {
      expect(summary.story[1]).toMatch(/Contract input 2, ECDSA ALL/);
      expect(summary.story[2]).toContain('Wallet input 3');
      accepted = true;
      return true;
    },
    wallet:{ signTransactionInputs:async (txJsonString, signInputs) => {
      expect(accepted && txJsonString === request.txJsonString).toBe(true);
      expect(signInputs).toEqual(request.options.signInputs);
      return signPsktWithKey({ privateKey:identity(role), txJsonString, options:{ signInputs } });
    } },
  });
  const reply = signatureReplyFile(signed.r, pub(role));
  const next = importSignatureReply(read, pub(role), JSON.stringify(reply));
  expect(next.stillNeeded).toBe(1);
  const external = signingRequestFile(next, pub('payer'));
  expect(external.options.signInputs).toEqual([{ index:3, sighashType:1 }]);
  const { signatures } = signPsktWithKey({ ...external, privateKey:identity('payer') });
  const done = importSignatureReply(next, pub('payer'), JSON.stringify({ id:external.id, signatures }));
  const body = cosignBody(done, { checkOnly:true });
  expect(body.source_addresses).toEqual(['','',address(role),address('payer')]);
  expect(inspectCosign(done, body.transaction).mass).toBe(inspectCosign(read).mass);
  return { tx:body.transaction, prev:read.u.tx.inputs };
}

it('exchanges different schemes for one account without signing another fee payer’s coin', async () => {
  await exchange();
  const { read, role } = multiOwner();
  const signed = importSignatureReply(read, pub(role), JSON.stringify(walletFile(read, role)));
  expect(signed.stillNeeded).toBe(1);
  expect(signed.slots.map(s => s.signed)).toEqual([true,true,true,false]);
});
it('keeps ECDSA in the online request and refuses to downgrade it for a Schnorr-only reader', () => {
  const { read, role, rows } = multiOwner();
  const evidence = {
    network:'mainnet', spendId:read.id,
    observation:sampleObservation(),
    coins:rows.map(({ outpoint, utxoEntry:c }) => ({
      unspent:true, blockDaaScore:c.blockDaaScore,
      txid:outpoint.transactionId, index:outpoint.index, amountSompi:c.amount,
      version:c.scriptPublicKey.version, scriptHex:c.scriptPublicKey.scriptPublicKey,
      isCoinbase:c.isCoinbase, covenantId:c.covenantId ?? null,
    })),
  };
  const supported = importSignatureReply(read, pub(role), JSON.stringify(walletFile(read, role)));
  const file = signatureReplyFile(supported, pub(role));
  expect(file.signatures.map(s => s.scheme)).toEqual(['schnorr','ecdsa','schnorr']);
  expect(() => reviewPartial(JSON.stringify(toPortable(supported)), JSON.stringify(evidence))).toThrow(/Schnorr SIGHASH_ALL/);
  file.signatures[1].scheme = 'schnorr';
  expect(() => importSignatureReply(read, pub(role), JSON.stringify(file))).toThrow(/signature type/);
  expect(read.sigs).toEqual({});
});
it('keeps alternate hash modes in the reviewed wallet flow and refuses detached conversion', async () => {
  const { read, rows, role } = multiOwner(129);
  expect(() => signingRequestFile(read, pub(role))).toThrow(/require SIGHASH_ALL/);
  let prompts = 0;
  const signed = await signMine(read, {
    xonly:pub(role), fetchImpl:localCoins(rows),
    ask:async summary => summary.story[1].includes('ECDSA ALL_ANYONE') && summary.story[1].includes('only this coin'),
    wallet:{ signTransactionInputs:async (txJsonString, signInputs) => {
      prompts++;
      expect(signInputs[1].sighashType).toBe(129);
      return signPsktWithKey({ privateKey:identity(role), txJsonString, options:{ signInputs } });
    } },
  });
  expect(prompts).toBe(1);
  expect(signed.signedNow).toBe(3);
  expect(() => signatureReplyFile(signed.r, pub(role))).toThrow(/require SIGHASH_ALL/);
});
it.skipIf(!existsSync(replay))('executes both custom witnesses and both independently paid inputs in the VM', async () => {
  const { tx, prev } = await exchange();
  for (const index of [0,1,2,3]) expect(runInput(tx, prev, index)).toBe(true);
  tx.outputs[1].amount = String(BigInt(tx.outputs[1].amount) - 1n);
  for (const index of [0,1,2,3]) expect(runInput(tx, prev, index)).toBe(false);
});

// Swap the two arguments so the public branch flag is consumed before
// CHECKSIG. The public key on the selected branch must match the signer.
function customInputs() {
  const redeem = '7c63' + p2pkLock(pub('seller')) + '67' + p2pkLock(pub('erin')) + '68';
  return ['seller','erin'].map((role, index) => ({
    previous_outpoint:{ transaction_id:'11'.repeat(32), index },
    value_sompi:'1000000000', compute_budget:60, daa_score:'10', redeem_hex:redeem,
    unlocking_args:[index ? '' : '01', { signer:pub(role), param:'approval' }],
  }));
}

async function independentCopies() {
  const { handlers, plan, approvals, rows } = mixed(customInputs());
  const maker = handlers('buyer');
  const first = await maker['tx.partial']({ plan });
  expect(first.still_needed).toBe(2);
  expect(approvals[0].inputs.map(i => i.index)).toEqual([2,3]);
  // Both participants work from the same initial copy, without seeing the
  // other's response. Resume from a file and a link in separate sessions.
  const [a,b] = await Promise.all([
    handlers('seller')['tx.cosign']({ partial:JSON.stringify(first.partial) }),
    handlers('erin')['tx.cosign']({ partial:first.link }),
  ]);
  expect([a.still_needed, b.still_needed]).toEqual([1,1]);
  const resumed = handlers('buyer');
  const joined = await resumed['tx.status']({ partial:b.code, other:a.partial });
  const again = await resumed['tx.status']({ partial:joined.partial, other:a.code });
  expect(again.signed).toBe(4);
  expect(again.complete).toBe(true);
  expect(again.id).toBe(first.id);
  expect(again.partial).toEqual(joined.partial);
  expect(approvals).toHaveLength(3);
  const { body } = await resumed['tx.complete']({ partial:again.code, check_only:true });
  expect(body.check_only).toBe(true);
  const read = await openPartial(again.partial);
  expect(read.slots.map(s => s.offset)).toEqual([3,2,null,null]);
  expect(inspectCosign(read, body.transaction).fee).toBe(2800000n);
  const evidence = {
    network:'mainnet', spendId:again.id,
    observation:sampleObservation(),
    coins:rows.map(({ outpoint, utxoEntry:c }) => ({
      unspent:true, blockDaaScore:c.blockDaaScore,
      txid:outpoint.transactionId, index:outpoint.index, amountSompi:c.amount,
      version:c.scriptPublicKey.version, scriptHex:c.scriptPublicKey.scriptPublicKey,
      isCoinbase:c.isCoinbase, covenantId:c.covenantId ?? null,
    })),
  };
  const offline = reviewPartial(JSON.stringify(first.partial), JSON.stringify(evidence));
  const recovered = offline.merge(JSON.stringify(a.partial)).merge(JSON.stringify(b.partial));
  expect(recovered.checkBody()).toEqual(body);
  return { tx:body.transaction, prev:read.u.tx.inputs };
}

it('assembles two custom branches and resumes independent approvals without duplicate signatures', async () => {
  await independentCopies();
});

it.skipIf(!existsSync(replay))('executes the ordered arguments and refuses a changed branch in the local VM', async () => {
  const { tx, prev } = await independentCopies();
  for (const index of [0,1,2,3]) expect(runInput(tx, prev, index)).toBe(true);
  tx.inputs[0].signatureScript = '00' + tx.inputs[0].signatureScript.slice(4);
  tx.inputs[1].signatureScript = '0101' + tx.inputs[1].signatureScript.slice(2);
  for (const index of [0,1]) expect(runInput(tx, prev, index)).toBe(false);
});

it.skipIf(!existsSync(replay))('resumes different quorums per treasury, compares the offline body and executes every input', () => {
  const { spendText, evidenceText, signatureFile, key } = samplePartial();
  const read = readPartial(spendText);
  const file = JSON.parse(spendText);
  for (const [role, index] of [['bob',0], ['carol',1]]) {
    const signature = JSON.parse(signatureFile(role)).signatures.find(s => s.index === index);
    const slot = read.slots.find(s => s.input === index && s.signer === key(role));
    file.sigs[slot.n] = signature.signatureHex;
  }
  const resumed = readPartial(file);
  const both = importSignatureReply(resumed, key('alice'), signatureFile('alice'));
  expect(both.counts.map(c => c.have)).toEqual([2,2]);
  expect(both.stillNeeded).toBe(1);
  const last = importSignatureReply(both, key('payer'), signatureFile('payer'));
  const portable = JSON.stringify({ ...file, sigs:last.sigs });
  const online = cosignBody(readPartial(portable), { checkOnly:true });
  expect(online).toEqual(reviewPartial(portable, evidenceText).checkBody());
  const tx = online.transaction;
  const prev = read.u.tx.inputs;
  for (const index of [0,1,2]) expect(runInput(tx, prev, index)).toBe(true);
  const alice = read.slots.find(s => s.input === 1 && s.signer === key('alice'));
  const offset = alice.offset * 2;
  const src = tx.inputs[1].signatureScript;
  tx.inputs[1].signatureScript = src.slice(0,offset) + '00'.repeat(64) + src.slice(offset + 128);
  expect(runInput(tx, prev, 1)).toBe(false);
  expect(runInput(tx, prev, 0)).toBe(true);
});

it.each([
  ['ambiguous script', { signature_script_hex:'00' }, /either/],
  ['ambiguous slots', { sig_slots:[] }, /either/],
  ['manual offset', { unlocking_args:[{ signer:pub('seller'), witness_offset:2 }] }, /explicit/],
  ['missing signer', { unlocking_args:[{}] }, /explicit/],
  ['invalid key', { unlocking_args:[{ signer:'11' }] }, /32 byte/],
  ['odd argument', { unlocking_args:['1'] }, /even-length/],
  ['blank redeem', { redeem_hex:'' }, /redeem script/],
  ['incorrect lock', { redeem_hex:'51' }, /match input/],
])('rejects %s before the wallet signs', async (_label, patch, message) => {
  const { handlers, plan, approvals } = mixed(customInputs());
  Object.assign(plan.inputs[0], patch);
  await expect(handlers('buyer')['tx.partial']({ plan })).rejects.toThrow(message);
  expect(approvals.every(a => !a.inputs)).toBe(true);
});

// A timed split to two precise successors, then a second distinct timed spend
// by independent owners. The second fixture uses a locally computed parent
// ID. No confirmation, indexing, DAA progression or relay is inferred.
function splitPlan() {
  const id = 'ab'.repeat(32);
  const owners = ['seller','erin'];
  const outputs = owners.map((role, index) => {
    const redeem = '016eb0' + p2pkLock(pub(role));
    return {
      value_sompi:index ? '49000000':'48000000',
      script_public_key_hex:p2shSpkHex(hexToBytes(redeem)), redeem_hex:redeem,
      covenant:{ authorizing_input:0, covenant_id:id },
    };
  });
  // Lock 100, two authorized outputs, same covenant IDs, exact output
  // scripts and amounts. Replaying a mutation needs no signature here.
  const restrictions = outputs.map((o, n) => {
    const idx = n ? '51':'00';
    return '00cf' + idx + 'd588' + idx + 'c3' + bytesToHex(push(hexToBytes('0000' + o.script_public_key_hex))) +
      '88' + idx + 'c2' + bytesToHex(push(scriptNum(o.value_sompi))) + '9d';
  }).join('');
  const redeem = '0164b000cb529d' + restrictions + '51';
  const input = {
    previous_outpoint:{ transaction_id:'bb'.repeat(32), index:3 },
    value_sompi:'100000000', compute_budget:60, daa_score:'10', sequence:'17',
    redeem_hex:redeem, covenant_id:id, unlocking_args:[],
  };
  return { inputs:[input], outputs, fee_inputs:[], lock_time:'100', payload_hex:'abcd' };
}

function successorPlan() {
  const first = splitPlan();
  const prepared = prepareCosignPlan({ plan:first });
  const txid = transactionIdFor(prepared.body);
  const inputs = first.outputs.map((out, index) => ({
    previous_outpoint:{ transaction_id:txid, index }, value_sompi:out.value_sompi,
    script_public_key_hex:out.script_public_key_hex, redeem_hex:out.redeem_hex,
    covenant_id:out.covenant.covenant_id, daa_score:'0', sequence:'18', compute_budget:60,
    unlocking_args:[{ signer:pub(index ? 'erin':'seller') }],
  }));
  const fee_inputs = ['payer','buyer'].map((role,index) => ({
    previous_outpoint:{ transaction_id:'cc'.repeat(32), index },
    signer:pub(role), value_sompi:'1500000', compute_budget:11, daa_score:'5', sequence:String(index + 1),
  }));
  const outputs = first.outputs.map((out,index) => ({
    ...out, covenant:{ ...out.covenant, authorizing_input:index },
  }));
  return { inputs, fee_inputs, outputs, lock_time:'110' };
}

function walletFile(read, role) {
  const request = signingRequestFile(read, pub(role));
  const { signedJson } = signPsktWithKey({ ...request, privateKey:identity(role) });
  return { id:read.id, signedJson };
}

it.skipIf(!existsSync(replay))('executes a timed keyless split and rejects early, underpaid, reordered and unbound successors', () => {
  const prepared = prepareCosignPlan({ plan:splitPlan() });
  expect(prepared).toMatchObject({ kind:'keyless', partial:null, request:null, body:{ check_only:true } });
  const tx = prepared.body.transaction;
  const prev = prepared.read.u.tx.inputs;
  expect(tx.inputs[0].sequence).toBe(17);
  expect(tx.payload).toBe('abcd');
  expect(runInput(tx, prev, 0)).toBe(true);
  for (const change of [
    t => { t.lockTime--; },
    t => { t.outputs[0].amount = '47999999'; },
    t => { t.outputs[1].amount = '48999999'; },
    t => { t.outputs.reverse(); },
    t => { delete t.outputs[1].covenant; },
  ]) {
    const wrong = structuredClone(tx);
    change(wrong);
    expect(runInput(wrong, prev, 0)).toBe(false);
  }
});

it.skipIf(!existsSync(replay))('executes both parent outputs and two independent fee payers after four separate signing sessions', () => {
  const plan = successorPlan();
  const initial = prepareCosignPlan({ plan });
  expect(initial.summary.networkFee).toBe(3000000n);
  expect(initial.request).toBeNull();
  expect(initial.read.u.tx.inputs.map(i => i.sequence)).toEqual(['18','18','1','2']);
  const order = ['seller','buyer','erin','payer'];
  const replies = order.map(role => walletFile(initial.read,role));
  let saved = initial.partial;
  for (const [n, role] of order.entries()) {
    const reopened = prepareCosignPlan({ plan:JSON.parse(JSON.stringify(saved)), xonly:pub(role), address:address(role) });
    expect(reopened.body).toBeNull();
    expect(reopened.request.options.signInputs.map(i => i.index)).toEqual([[0],[3],[1],[2]][n]);
    const next = importSignatureReply(reopened.read, pub(role), JSON.stringify(replies[n]));
    saved = { ...saved, sigs:next.sigs };
  }
  const done = prepareCosignPlan({ plan:saved });
  expect(done.body.check_only).toBe(true);
  expect(done.body.source_addresses).toEqual(['','',address('payer'),address('buyer')]);
  const tx = done.body.transaction;
  const prev = done.read.u.tx.inputs;
  for (const i of [0,1,2,3]) expect(runInput(tx, prev, i)).toBe(true);
  tx.outputs[0].amount = '47999999';
  for (const i of [0,1,2,3]) expect(runInput(tx, prev, i)).toBe(false);
});

it.each([
  ['missing budget', t => { delete t.inputs[0].computeBudget; }],
  ['changed sequence', t => { t.inputs[2].sequence = '19'; }],
  ['changed input binding', t => { t.inputs[0].utxo.covenantId = null; }],
  ['changed output binding', t => { t.outputs[0].covenant.authorizingInput = 1; }],
  ['extra signer', t => { t.inputs[2].partialSigs = t.inputs[0].partialSigs; }],
  ['missing signature', t => { delete t.inputs[0].partialSigs; }],
  ['bad signature', t => { t.inputs[0].partialSigs[pub('seller')] = '11'.repeat(64); }],
])('refuses a signedJson response with %s', (_label, change) => {
  const { read } = prepareCosignPlan({ plan:successorPlan() });
  const f = walletFile(read,'seller');
  const wire = JSON.parse(f.signedJson);
  change(wire);
  f.signedJson = JSON.stringify(wire);
  expect(() => importSignatureReply(read, pub('seller'), JSON.stringify(f))).toThrow();
  expect(read.sigs).toEqual({});
});

it.each([
  ['duplicate budget', '"computeBudget":60', '"computeBudget":0,"computeBudget":60'],
  ['fractional budget', '"computeBudget":60', '"computeBudget":60.0000000000000001'],
  ['escaped binding', '"authorizingInput":0', '"authorizing\\u0049nput":1,"authorizingInput":0'],
  ['payload override', '"payload":""', '"payload":"ff","payload":""'],
])('rejects an ambiguous signedJson %s even if ordinary JSON parsing hides it', (_label, original, changed) => {
  const { read } = prepareCosignPlan({ plan:successorPlan() });
  const reply = walletFile(read, 'seller');
  const wire = reply.signedJson.replace(original, changed);
  expect(wire).not.toEqual(reply.signedJson);
  expect(JSON.parse(wire)).toEqual(JSON.parse(reply.signedJson));
  expect(() => importSignatureReply(read, pub('seller'), JSON.stringify({ ...reply, signedJson:wire })))
    .toThrow(/Duplicate|exact integer/);
  expect(read.sigs).toEqual({});
});

it.each([
  ['wrong lock', p => { p.inputs[0].redeem_hex = '51'; }, /supplied lock/],
  ['wrong owner', p => { p.fee_inputs[0].script_public_key_hex = p2pkLock(pub('buyer')); }, /signer/],
  ['duplicate fee input', p => { p.fee_inputs[0] = p.fee_inputs[1]; }, /twice|Duplicate/],
  ['incorrect fee', p => { p.fee_inputs[0].value_sompi = '18000000'; }, /unallocated/],
  ['unsafe sequence', p => { p.inputs[0].sequence = '18446744073709551615'; }, /exact JSON/],
  ['unsafe fee sequence', p => { p.fee_inputs[0].sequence = '18446744073709551615'; }, /exact JSON/],
  ['incorrect continuity', p => { p.outputs[0].covenant.covenant_id = '22'.repeat(32); }, /binding/],
  ['duplicate amount field', p => { p.outputs[0].amount = 48000000; }, /unsupported fields/],
  ['foreign script version', p => { p.inputs[0].version = 1; }, /unsupported fields/],
  ['ambiguous genesis', p => { p.outputs[0].covenant.genesis = true; }, /unsupported fields/],
])('refuses %s before producing a request', (_label, change, reason) => {
  const plan = successorPlan();
  change(plan);
  expect(() => prepareCosignPlan({ plan })).toThrow(reason);
});

it('preserves the external ID for every account and rechecks parent identity against indexed records', async () => {
  const plan = successorPlan();
  const { read } = prepareCosignPlan({ plan });
  for (const role of ['seller','erin','buyer','payer']) {
    expect(prepareCosignPlan({ plan, xonly:pub(role), address:address(role) }).read.id).toBe(read.id);
  }
  const rows = read.u.tx.inputs.map(i => nodeRow(i.transactionId,i.index,i.utxo.scriptPublicKey.slice(4),i.utxo.amount,i.utxo.covenantId));
  await verifyCosignCoins(read, { fetchImpl:localCoins(rows) });
  rows[1].outpoint.transactionId = 'ff'.repeat(32);
  await expect(verifyCosignCoins(read, { fetchImpl:localCoins(rows) })).rejects.toThrow(/unspent coin/);
});

it('keeps auto-selected change separate from an explicit fee list', () => {
  const plan = successorPlan();
  const opts = { plan, xonly:pub('payer'), address:address('payer'),
    coins:[{ txid:'dd'.repeat(32), index:0, amount:100000000n, daa:'9', address:address('payer') }] };
  expect(prepareCosignPlan(opts).shape.outputs).toHaveLength(2);
  delete plan.fee_inputs;
  const prepared = prepareCosignPlan(opts);
  expect(prepared.shape.outputs).toHaveLength(3);
  expect(prepared.shape.outputs[2].address).toBe(address('payer'));
  expect(prepared.shape.inputs[2].txid).toBe('dd'.repeat(32));
  expect(prepared.request.options.signInputs).toEqual([{ index:2, sighashType:1 }]);
  expect(prepareCosignPlan({ plan:prepared.partial }).partial).toEqual(prepared.partial);
  expect(() => prepareCosignPlan({ ...opts, address:address('seller') })).toThrow(/do not match/);
});

it('preserves the reviewed fee for an externally filled witness and rejects a fee below relay mass', () => {
  const plan = splitPlan();
  delete plan.fee_inputs;
  const { signatureScript } = prepareCosignPlan({ plan }).read.u.tx.inputs[0];
  const input = plan.inputs[0];
  delete input.unlocking_args;
  input.signature_script_hex = signatureScript;
  plan.outputs[1].value_sompi = '50000000';
  const prepared = prepareCosignPlan({ plan });
  expect(prepared.shape.fee).toBe(2000000n);
  expect(prepared.body.transaction.inputs[0].signatureScript).toBe(signatureScript);
  plan.outputs[1].value_sompi = '51999999';
  expect(() => prepareCosignPlan({ plan })).toThrow(/fee is too low/);
});

it('keeps native PSKT conversion disabled while the pinned SDK drops budgets and bindings', async () => {
  const sdk = await import('@onekeyfe/kaspa-wasm/kaspa.js');
  sdk.initSync({ module:readFileSync('node_modules/@onekeyfe/kaspa-wasm/kaspa_bg.wasm.bin') });
  const { read } = prepareCosignPlan({ plan:successorPlan() });
  const original = read.u.tx;
  expect(original.inputs[0].computeBudget).toBe(60);
  expect(original.inputs[0].utxo.covenantId).toBe('ab'.repeat(32));
  expect(original.outputs[1].covenant.authorizingInput).toBe(1);
  let signed = read;
  for (const role of ['seller','erin','buyer','payer']) {
    signed = importSignatureReply(signed, pub(role), JSON.stringify(walletFile(read, role)));
  }
  const id = transactionIdFor(cosignBody(signed, { checkOnly:true }));
  const tx = sdk.Transaction.deserializeFromSafeJSON(JSON.stringify({ id, ...original }));
  try {
    const roundtrip = JSON.parse(tx.serializeToSafeJSON());
    expect(roundtrip.inputs[0].computeBudget).toBeUndefined();
    expect(roundtrip.inputs[0].utxo.covenantId).toBeUndefined();
    expect(roundtrip.outputs[1].covenant).toBeUndefined();
    expect(() => readSpendPlan(JSON.stringify(roundtrip))).toThrow(/PSKT/);
    const reply = walletFile(read, 'seller');
    roundtrip.inputs[0].partialSigs = JSON.parse(reply.signedJson).inputs[0].partialSigs;
    reply.signedJson = JSON.stringify(roundtrip);
    expect(() => importSignatureReply(read, pub('seller'), JSON.stringify(reply))).toThrow(/changed the reviewed transaction/);
    expect(read.sigs).toEqual({});
  } finally { tx.free(); }
});

function interleaved(order) {
  const plan = successorPlan();
  plan.input_order = order;
  plan.payload_hex = '0001aaff';
  plan.outputs.forEach((o, n) => { o.covenant.authorizing_input = order.indexOf(n); });
  return plan;
}

it.each([[0,2,1,3],[2,0,3,1],[2,3,1,0]].map(order => [order]))(
  'preserves exact input positions %j from the external plan through offline exchange and finalization', order => {
    const plan = interleaved(order);
    const { read, shape, partial } = prepareCosignPlan({ plan });
    const fee = [2,3].map(n => order.indexOf(n));
    expect(shape.inputs.map(i => i.contract)).toEqual(order.map(n => n < 2));
    expect(read.u.tx.inputs.map(i => i.sequence)).toEqual(order.map(n => ['18','18','1','2'][n]));
    expect(read.u.tx.outputs.map(o => o.covenant.authorizingInput)).toEqual([order.indexOf(0),order.indexOf(1)]);
    const evidence = {
      network:'mainnet', spendId:read.id, payloadHex:plan.payload_hex,
      observation:sampleObservation(),
      coins:[...plan.inputs,...plan.fee_inputs].map((c,n) => ({
        unspent:true, blockDaaScore:c.daa_score && c.daa_score !== '0' ? c.daa_score : '11',
        txid:c.previous_outpoint.transaction_id, index:c.previous_outpoint.index,
        amountSompi:c.value_sompi, version:0, scriptHex:n < 2 ? c.script_public_key_hex : p2pkLock(c.signer),
        isCoinbase:false, covenantId:c.covenant_id ?? null,
      })),
    };
    const file = JSON.stringify(partial);
    expect(() => reviewPartial(file, JSON.stringify({ ...evidence, payloadHex:'00' }))).toThrow(/payload/);
    let offline = reviewPartial(file, JSON.stringify(evidence));
    expect(offline.inputs.map(c => c.contract)).toEqual(shape.inputs.map(c => c.contract));
    expect(offline.mass).toBe(String(shape.mass));
    let online = read;
    for (const [source,role] of ['seller','erin','payer','buyer'].entries()) {
      const request = offline.request(pub(role));
      expect(request).toEqual(signingRequestFile(online, pub(role)));
      expect(request.options.signInputs).toEqual([{ index:order.indexOf(source), sighashType:1,
        ...(source < 2 ? { p2sh:true } : {}) }]);
      const { signatures } = signPsktWithKey({ ...request, privateKey:identity(role) });
      const reply = JSON.stringify({ id:read.id, signatures });
      offline = offline.merge(reply);
      online = importSignatureReply(online,pub(role),reply);
    }
    const body = offline.checkBody();
    expect(body.source_addresses[fee[0]]).toBe(address('payer'));
    expect(body.source_addresses[fee[1]]).toBe(address('buyer'));
    expect(body.transaction.payload).toBe('0001aaff');
    expect(body).toEqual(cosignBody(online,{ checkOnly:true }));
    if (existsSync(replay)) for (const i of order) expect(runInput(body.transaction,read.u.tx.inputs,i)).toBe(true);
  });

it.skipIf(!existsSync(replay))('executes a fee-first wallet exchange after property reordering and rejects an altered witness', () => {
  const { read } = prepareCosignPlan({ plan:interleaved([2,0,3,1]) });
  let copy = read;
  for (const role of ['buyer','erin','seller','payer']) {
    const reply = walletFile(read, role);
    const tx = JSON.parse(reply.signedJson);
    reply.signedJson = JSON.stringify(Object.fromEntries(Object.entries(tx).reverse()), null, 2);
    copy = importSignatureReply(copy, pub(role), JSON.stringify(reply));
    expect(copy.unsigned).toBe(read.unsigned);
  }
  const { transaction } = cosignBody(copy, { checkOnly:true });
  expect(transaction.inputs.map(i => i.computeBudget)).toEqual([11,60,11,60]);
  expect(transaction.outputs.map(o => o.covenant.authorizingInput)).toEqual([1,3]);
  expect(transaction.payload).toBe('0001aaff');
  for (const index of [0,1,2,3]) expect(runInput(transaction, read.u.tx.inputs, index)).toBe(true);
  transaction.inputs[1].signatureScript = transaction.inputs[3].signatureScript;
  expect(runInput(transaction, read.u.tx.inputs, 1)).toBe(false);
});

// A public argument followed by a Schnorr signature. The original redeem
// script checks the exact argument before CHECKSIG. The offline reader
// supports a four-byte selector but cannot infer a larger argument's purpose.
it.skipIf(!existsSync(replay)).each(['01020304','0102030405'])(
  'keeps external script bytes and distinguishes the offline argument limit for %s', async argument => {
    const redeem = '7c' + bytesToHex(push(hexToBytes(argument))) + '88' + p2pkLock(pub('seller'));
    const bytes = hexToBytes(redeem);
    const { record } = await readSpendFile(new File([bytes], 'covenant.bin'));
    expect(record.redeem_hex).toBe(redeem);
    const lock = p2shSpkHex(bytes);
    expect(record.script_public_key).toBe(lock);
    const plan = {
      inputs:[{
        previous_outpoint:{ transaction_id:'11'.repeat(32), index:0 }, value_sompi:'1000000000',
        redeem_hex:record.redeem_hex, script_public_key_hex:lock, compute_budget:60, daa_score:'14',
        unlocking_args:[argument, { signer:pub('seller') }],
      }],
      outputs:[{ script_public_key_hex:p2pkLock(pub('buyer')), value_sompi:'1000000000' }],
      fee_inputs:[successorPlan().fee_inputs[0]], input_order:[1,0],
    };
    const planText = JSON.stringify(plan);
    const { read, partial } = prepareCosignPlan({ plan:readSpendPlan(planText) });
    const evidence = JSON.stringify({
      network:'mainnet', spendId:read.id,
      observation:sampleObservation(),
      coins:[...plan.inputs,...plan.fee_inputs].map((c,n) => ({
        unspent:true, blockDaaScore:c.daa_score && c.daa_score !== '0' ? c.daa_score : '11',
        txid:c.previous_outpoint.transaction_id, index:c.previous_outpoint.index,
        amountSompi:c.value_sompi, version:0, scriptHex:n ? p2pkLock(c.signer) : lock,
        isCoinbase:false, covenantId:null,
      })),
    });
    let signed = read;
    for (const role of ['seller','payer']) {
      signed = importSignatureReply(signed, pub(role), JSON.stringify(walletFile(read, role)));
    }
    const body = cosignBody(signed, { checkOnly:true });
    expect(body.source_addresses).toEqual([address('payer'),'']);
    const portable = JSON.stringify({ ...partial, sigs:signed.sigs });
    if (argument.length === 8) expect(reviewPartial(portable, evidence).checkBody()).toEqual(body);
    else expect(() => reviewPartial(portable, evidence)).toThrow(/Unsupported witness arguments/);
    const tx = body.transaction;
    const witness = tx.inputs[1].signatureScript;
    expect(witness.startsWith(bytesToHex(push(hexToBytes(argument))))).toBe(true);
    expect(witness.endsWith(bytesToHex(push(bytes)))).toBe(true);
    for (const index of [0,1]) expect(runInput(tx, read.u.tx.inputs, index)).toBe(true);
    tx.inputs[1].signatureScript = witness.slice(0,2) + 'ff' + witness.slice(4);
    expect(runInput(tx, read.u.tx.inputs, 1)).toBe(false);
    expect(JSON.stringify(plan)).toBe(planText);
    expect(read.sigs).toEqual({});
  });

it('refuses ambiguous permutations, misplaced fee slots and changed authorizations', () => {
  const plan = interleaved([2,0,3,1]);
  for (const input_order of [[2,0,3,3],[2,0,3],[2,0,3,7],[2,0,3,'1']]) {
    expect(() => prepareCosignPlan({ plan:{ ...plan, input_order } })).toThrow(/exactly once/);
  }
  const { partial } = prepareCosignPlan({ plan });
  for (const map of [undefined, [0,1],[0,2],[1,1],[3,1],[1,4],[1]]) {
    const unsigned = canonical({ ...JSON.parse(partial.unsigned), contract_inputs:map });
    expect(() => prepareCosignPlan({ plan:{ ...partial, unsigned, id:partialId(unsigned) } })).toThrow();
  }
  plan.outputs[0].covenant.authorizing_input = 0;
  expect(() => prepareCosignPlan({ plan })).toThrow(/final input position/);
});

it('requires SINGLE coverage at the final position, even for an interleaved funding coin', () => {
  const layout = interleaved([2,3,0,1]);
  layout.funding_sighash = 4;
  const { request } = prepareCosignPlan({ plan:layout, xonly:pub('payer') });
  expect(request.options.signInputs).toEqual([{ index:0, sighashType:4 }]);
  expect(() => prepareCosignPlan({ plan:{ ...interleaved([2,0,3,1]), funding_sighash:4 } })).toThrow(/position 3/);
});
