// Tests only. Reuse the compiled Treasury ABI and its public deterministic
// fixture identities from cosignEngine.test.js. No network or wallet calls.
import { schnorr } from '@noble/curves/secp256k1';
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex } from '@noble/hashes/utils';
import fixtures from './platform/__tests__/cosign.fixtures.json';
import { contractOf, planInput } from './platform/covenantKit.js';
import { cleanPlan, walletRequest } from './platform/txSign.js';
import { buildPartial, readPartial, addSignatures, toPortable, slotDigest } from './platform/partialSpend.js';

export function sampleObservation() {
  return {schema:'covex.unspent.v1', tipHash:'bc'.repeat(32), tipDaaScore:'1000000000',
    observedAtMs:Date.now(), synced:true};
}

export function samplePartial() {
  const identity = role => sha256(new TextEncoder().encode('covex test key:' + role));
  const key = role => bytesToHex(schnorr.getPublicKey(identity(role)));
  const fx = fixtures.Treasury;
  const treasury = contractOf(fx, 'Treasury');
  const signer = { sa:key('alice'), sb:key('bob'), sc:key('carol') };
  const inputs = [0,1].map(index => {
    const row = planInput(treasury, {
      txid:'11'.repeat(32), index, value:'100000000', redeem_hex:fx.script_hex, daa_score:'10',
    }, 'spend', {}, { budget:60 });
    return { ...row, min_signatures:2, sig_slots:row.sig_slots.map(s => ({ ...s, optional:true, signer:signer[s.param] })) };
  });
  const plan = cleanPlan({
    entry:'spend', inputs,
    outputs:[{ script_public_key_hex:'20' + key('payee') + 'ac', value_sompi:'297000000' }],
  }, key('payer'), { cosign:true });
  const funding = { coins:[{ txid:'22'.repeat(32), index:3, amount:100000000n }], change:0n };
  const request = walletRequest(plan, funding, key('payer'));
  const partial = buildPartial({ plan, request, funding, madeBy:key('payer'), now:1 });
  const r = readPartial(partial);
  const spendText = JSON.stringify(partial);
  const evidence = {
    network:'mainnet', spendId:partial.id, observation:sampleObservation(), coins:r.u.tx.inputs.map((input,i) => ({
      unspent:true, blockDaaScore:i < 2 ? '10' : '5',
      txid:input.transactionId, index:input.index, amountSompi:input.utxo.amount, version:0,
      scriptHex:input.utxo.scriptPublicKey.slice(4), isCoinbase:false, covenantId:null,
    })),
  };
  const signatureFile = role => {
    const pubkeyHex = key(role);
    const signatures = r.slots.filter(s => s.signer === pubkeyHex).map(s => ({
      index:s.input, pubkeyHex, signatureHex:bytesToHex(schnorr.sign(slotDigest(r.u, s, r.parsed), identity(role))),
      scheme:s.scheme, sighashType:s.sighash,
    }));
    return JSON.stringify({ id:partial.id, signatures });
  };
  const signedCopy = role => JSON.stringify(toPortable(addSignatures(r, JSON.parse(signatureFile(role)).signatures)));
  return { spendText, evidenceText:JSON.stringify(evidence), key, signatureFile, signedCopy };
}
