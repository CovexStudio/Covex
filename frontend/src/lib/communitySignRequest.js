// Version-1 sighash for an entry the caller compiled. The covenant id is
// committed. This module does not hold a key, invent a witness, or submit.

import { markP2shInputs } from './p2shSignInputs.js';
import { previewSignPskt } from '../wallet/ext/signPskt.js';
import { ENGINE_OUTPOINT, ENGINE_SIGOP } from './covenantTx.js';
import { p2shScriptHex } from './ticket10.js';

const SIGN_INPUTS = Object.freeze([{ index: 0, sighashType: 1 }]);

function closed(reason) {
  return {
    ok: false,
    signed: false,
    broadcast: false,
    submitted: false,
    fundable: false,
    holdsKey: false,
    reason,
  };
}

function redeemBytes(hex) {
  const clean = String(hex || '').replace(/\s+/g, '').toLowerCase();
  if (!/^[0-9a-f]+$/.test(clean) || clean.length % 2 !== 0 || clean.length === 0) return null;
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i += 1) out[i] = Number.parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  return out;
}

function packed(scriptHex) {
  return `0000${scriptHex}`;
}

/**
 * Build the wallet JSON for one simulated version-1 covenant spend.
 * ok is true only when the wallet digest equals the engine sighash.
 */
export function communitySignJson({
  redeemHex,
  sighashHex,
  covenantId,
  outpointHex = '',
  inputAmount = 1000,
  lockTime = 0,
  outputs,
} = {}) {
  const id = String(covenantId || '').trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(id)) {
    return closed('The covenant id is not 32 bytes. This page does not submit.');
  }
  const typedOutpoint = String(outpointHex || '').trim().toLowerCase();
  const outpoint = typedOutpoint === '' ? ENGINE_OUTPOINT : typedOutpoint;
  if (!/^[0-9a-f]{64}$/.test(outpoint)) {
    return closed('The outpoint must be 32 bytes. This page does not submit.');
  }
  const expected = String(sighashHex || '').trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(expected)) {
    return closed('The engine did not return a sighash. This page does not submit.');
  }
  const inputRedeem = redeemBytes(redeemHex);
  if (!inputRedeem) return closed('The compiler did not return a redeem. This page does not submit.');
  const rows = Array.isArray(outputs) && outputs.length
    ? outputs
    : [{ amount: inputAmount, redeemHex }];
  if (rows.length > 8) return closed('This page prepares at most 8 outputs. It does not submit.');
  let inputScript;
  try {
    inputScript = p2shScriptHex(inputRedeem);
  } catch {
    return closed('The locking script did not build. This page does not submit.');
  }
  const builtOutputs = [];
  for (const row of rows) {
    const amount = Number(row.amount);
    if (!Number.isInteger(amount) || amount < 0) {
      return closed('An output amount is not a whole number of sompi. This page does not submit.');
    }
    const outRedeem = redeemBytes(row.redeemHex || redeemHex);
    if (!outRedeem) return closed('An output redeem is not hex. This page does not submit.');
    let script;
    try {
      script = p2shScriptHex(outRedeem);
    } catch {
      return closed('An output locking script did not build. This page does not submit.');
    }
    builtOutputs.push({
      value: String(amount),
      scriptPublicKey: packed(script),
      covenant: { authorizingInput: 0, covenantId: id },
    });
  }
  const body = {
    version: 1,
    lockTime: String(lockTime),
    gas: '0',
    payload: '',
    subnetworkId: '00'.repeat(20),
    inputs: [{
      transactionId: outpoint,
      index: 0,
      sequence: '0',
      sigOpCount: ENGINE_SIGOP,
      signatureScript: '',
      utxo: {
        amount: String(inputAmount),
        scriptPublicKey: packed(inputScript),
        blockDaaScore: '0',
        isCoinbase: false,
      },
    }],
    outputs: builtOutputs,
  };
  let preview;
  try {
    preview = previewSignPskt({
      txJsonString: JSON.stringify(body),
      // Audit W-05: the covenant coin is marked p2sh, so the wallet check of its lock runs here too.
      options: { signInputs: markP2shInputs(body, SIGN_INPUTS) },
    });
  } catch (error) {
    return closed(`${error && error.message ? error.message : 'The wallet digest did not build.'} This page does not submit.`);
  }
  const digest = preview.digests[0] && preview.digests[0].sighashHex;
  if (digest !== expected) {
    return closed('The wallet digest does not match the engine sighash. This page does not submit.');
  }
  return {
    ok: true,
    signed: false,
    broadcast: false,
    submitted: false,
    fundable: false,
    holdsKey: false,
    txVersion: 1,
    txJsonString: JSON.stringify(body),
    sighashHex: digest,
    covenantId: id,
    outpointHex: outpoint,
    feeSompi: Number(preview.summary.feeSompi),
    reason: outpoint === ENGINE_OUTPOINT
      ? 'Version 1 commits the covenant id. The wallet digest matches the engine. This page does not hold a key and does not submit.'
      : 'Version 1 commits the covenant id and this outpoint. The wallet digest matches the engine. This page does not hold a key and does not submit.',
  };
}
