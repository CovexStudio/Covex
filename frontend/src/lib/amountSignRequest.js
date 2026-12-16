// The amount-state sighash the wallet can sign. Covex already attached the
// witness. This module does not choose outputs, hold a key, or submit.

import { markP2shInputs } from './p2shSignInputs.js';
import { previewSignPskt, signPsktWithKey } from '../wallet/ext/signPskt.js';
import { ENGINE_DAA, ENGINE_OUTPOINT, ENGINE_SIGOP, unsignedAmountTx } from './covenantTx.js';

const SIGN_INPUTS = Object.freeze([{ index: 0, sighashType: 1 }]);

function packed(scriptHex) {
  return `0000${scriptHex}`;
}

export function amountSignJson(toAmount) {
  const tx = unsignedAmountTx(toAmount);
  if (!tx.ok) return { ok: false, signed: false, broadcast: false, reason: tx.reason };
  const body = {
    version: 0,
    lockTime: '0',
    gas: '0',
    payload: '',
    subnetworkId: '00'.repeat(20),
    inputs: [{
      transactionId: tx.input.transactionId,
      index: tx.input.index,
      sequence: String(tx.input.sequence),
      sigOpCount: ENGINE_SIGOP,
      signatureScript: tx.witnessHex,
      utxo: {
        amount: String(tx.input.valueSompi),
        scriptPublicKey: packed(tx.input.scriptHex),
        blockDaaScore: String(ENGINE_DAA),
        isCoinbase: false,
      },
    }],
    outputs: [{
      value: String(tx.output.valueSompi),
      scriptPublicKey: packed(tx.output.scriptHex),
    }],
  };
  const txJsonString = JSON.stringify(body);
  const preview = previewSignPskt({ txJsonString, options: { signInputs: markP2shInputs(body, SIGN_INPUTS) } });
  const sighashHex = preview.digests[0].sighashHex;
  if (sighashHex !== tx.sighashHex) {
    return {
      ok: false,
      signed: false,
      broadcast: false,
      reason: 'The wallet digest does not match the unsigned transaction. This page does not submit.',
    };
  }
  if (tx.input.transactionId !== ENGINE_OUTPOINT) {
    return { ok: false, signed: false, broadcast: false, reason: 'The outpoint is not the local engine outpoint.' };
  }
  return {
    ok: true,
    signed: false,
    broadcast: false,
    fundable: false,
    txJsonString,
    sighashHex,
    witnessHex: tx.witnessHex,
    inputSompi: tx.input.valueSompi,
    outputSompi: tx.output.valueSompi,
    outputState: tx.output.stateAmount,
    feeSompi: Number(preview.summary.feeSompi),
    covenantId: tx.covenantId,
    reason: 'Covex attaches the covenant witness. This wallet signs this sighash. This page does not hold a key and does not submit.',
  };
}

export function signAmountSighash({ toAmount, privateKey }) {
  const request = amountSignJson(toAmount);
  if (!request.ok) throw new Error(request.reason);
  const signed = signPsktWithKey({
    txJsonString: request.txJsonString,
    options: { signInputs: markP2shInputs(request.txJsonString, SIGN_INPUTS) },
    privateKey,
  });
  return {
    ...request,
    signed: true,
    broadcast: false,
    signatureHex: signed.signatures[0].signatureHex,
    publicKey: signed.xonlyHex,
  };
}
