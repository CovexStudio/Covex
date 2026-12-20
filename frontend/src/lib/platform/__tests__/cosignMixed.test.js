// Two different compiled contracts, two explicit fee inputs, two recipients.
// Every identity and outpoint is synthetic. No network or provider access.
import { expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { schnorr, secp256k1 } from '@noble/curves/secp256k1';
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex } from '@noble/hashes/utils';
import { contractOf, planInput, p2pkLock } from '../covenantKit.js';
import { cosignHandlers, openPartial } from '../cosign.js';
import { canonical, partialId, readPartial } from '../partialSpend.js';
import { p2shSpkHex, hexToBytes } from '../codec.js';
import { signingRequestFile, importSignatureReply, signatureReplyFile } from '../cosignExchange.js';
import { signMine } from '../cosign.js';
import { cosignBody, inspectCosign } from '../cosignReview.js';
import { signPsktWithKey } from '../../../wallet/ext/signPskt.js';
import { addressFromScriptHex } from '../../../wallet/core/txReview.js';
import { localCoins, planRows, nodeRow } from './cosignNode.fixture.js';
import fixtures from './cosign.fixtures.json';

const identity = role => sha256(new TextEncoder().encode('covex test key:' + role));
const pub = role => bytesToHex(schnorr.getPublicKey(identity(role)));
const compressed = role => bytesToHex(secp256k1.getPublicKey(identity(role), true));
const address = role => addressFromScriptHex(p2pkLock(pub(role)));

function mixed() {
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
    inputs:[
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
        const approval = approvals.at(-1);
        expect(approval.role).toBe(role);
        approval.inputs = signInputs;
        return signPsktWithKey({ txJsonString, options:{ signInputs }, privateKey:identity(role) }).signedJson;
      },
    }),
    getProject:() => ({ id:'fixture', compiled:fixtures }),
    fetchCoins:async () => funding,
    fetchImpl:localCoins(rows),
  });
  return { handlers, plan, approvals };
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

// Only the unbound synthetic fixture above. Backend replay_blob_v2 byte order.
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
        num(coin.blockDaaScore, 8), num(0, 1), num(0, 1),
      ];
    }),
    num(tx.outputs.length, 2),
    ...tx.outputs.flatMap(o => [num(o.amount, 8), num(0, 2), ...data(o.scriptPublicKey.scriptPublicKey), num(0, 1)]),
    num(index, 2),
  ]);
  const result = spawnSync(replay, ['replay2', wire.toString('hex')], { timeout:5000, stdio:'pipe' });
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
      expect(summary.story[1]).toMatch(/Contract input 2 · ECDSA ALL/);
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
