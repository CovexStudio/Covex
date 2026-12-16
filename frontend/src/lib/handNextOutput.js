// The wallet request for one unsigned next output.
// The visitor's wallet is the signer. This page does not sign, does not add a
// second signature, and does not hold the stake. There is no transaction id.

import { markP2shInputs } from './p2shSignInputs.js';
import { calcTxSighashHex } from './redeemer/spendSighash.js';
import { STATE_OUTPUT_GOLDEN_ID } from './genesisCovenant.js';

const KNOWN_SPENT_TX = 'b33958b97a87128feb27231dfbf1650b3fdc8aaf5fa794121fa2f443768dde7f';
const KNOWN_SPENT_ID = 'c529b877249a830b9c93b1ba0104e994e39c65302085dd2ae85b127b3026f8f8';
const LOCAL_ID = '07'.repeat(32);
const SIGHASH_ALL = 1;

function closed(reason) {
  return {
    handed: false,
    reason,
    request: null,
    sighashHex: '',
    covenantId: '',
    inputAmountSompi: '',
    outputAmountSompi: '',
    feeSompi: '',
    sigOpCount: 0,
    sigopBudget: 0,
    signed: false,
    pageSigned: false,
    cosigned: false,
    holdsStake: false,
    signable: false,
    transactionId: '',
    sendsKas: false,
    submit: false,
    broadcast: false,
  };
}

function hexId(raw) {
  const id = String(raw ?? '').trim().toLowerCase();
  return /^[0-9a-f]{64}$/.test(id) ? id : '';
}

function digits(raw) {
  const text = String(raw ?? '').trim();
  if (!/^\d+$/.test(text)) return null;
  return BigInt(text);
}

function versionHex(script) {
  return `0000${String(script || '').toLowerCase()}`;
}

/**
 * Package a built next output as the request a visitor wallet receives.
 * A private key, a provider, or a wallet port is refused. Nothing is signed.
 */
export function handNextOutput(plan, extras) {
  if (extras && (extras.privateKey || extras.provider || extras.wallet || extras.sign)) {
    return closed('This page does not sign. Covex does not add a signature and does not hold the deposit. This page does not send KAS.');
  }
  if (!plan || plan.built !== true || !plan.transaction) {
    return closed('There is no next output to hand over. This page does not sign and does not send KAS.');
  }
  if (plan.signable === true || plan.sendsKas === true || plan.submit === true || plan.broadcast === true || plan.signed === true || plan.pageSigned === true) {
    return closed('This page does not sign and does not send KAS.');
  }
  if (plan.transactionId) {
    return closed('This page does not invent a transaction id and does not send KAS.');
  }
  const tx = plan.transaction;
  const input = tx.inputs?.[0];
  const output = tx.outputs?.[0];
  const spent = hexId(input?.previousOutpoint?.transactionId);
  const id = hexId(output?.covenant?.covenantId);
  if (id === KNOWN_SPENT_ID || spent === KNOWN_SPENT_TX) {
    return closed('This coin is not unspent and has no revealed script. This page does not hand it to a wallet and does not send KAS.');
  }
  if (id === STATE_OUTPUT_GOLDEN_ID || id === LOCAL_ID || spent === '11'.repeat(32)) {
    return closed('This id is the local fixture. This page does not hand it to a wallet and does not send KAS.');
  }
  if (tx.version !== 1 || !Array.isArray(tx.inputs) || tx.inputs.length !== 1 || !Array.isArray(tx.outputs) || tx.outputs.length !== 1) {
    return closed('Covex does not hold the deposit. This page hands one input and one output, and does not send KAS.');
  }
  if (input.signatureScript || input.partialSigs || input.sigOpCount !== 0) {
    return closed('This page does not attach a signature. Version 1 input sigop count is 0. This page does not send KAS.');
  }
  if (!id || id !== hexId(plan.covenantId) || output.covenant.authorizingInput !== 0) {
    return closed('The output binding is not the covenant id of this coin. This page does not send KAS.');
  }
  const lock = String(input.utxo?.scriptPublicKey?.scriptPublicKey || '').toLowerCase();
  const nextScript = String(output.scriptPublicKey?.scriptPublicKey || '').toLowerCase();
  const amount = digits(input.utxo?.amount);
  const outputAmount = digits(output.amount);
  const fee = digits(plan.feeSompi);
  if (amount === null || outputAmount === null || fee === null || amount !== outputAmount + fee) {
    return closed('The amount and the fee must be decimal strings. This page does not send KAS.');
  }
  if (String(plan.inputAmountSompi) !== amount.toString(10) || String(plan.outputAmountSompi) !== outputAmount.toString(10)) {
    return closed('The amount and the fee must be decimal strings. This page does not send KAS.');
  }
  if (nextScript !== String(plan.outputScriptHex || '').toLowerCase() || !lock || !nextScript) {
    return closed('The next output script is not the one this page built. This page does not send KAS.');
  }
  const sighashHex = calcTxSighashHex({
    version: 1,
    inputIndex: 0,
    lockTime: 0,
    payloadHex: '',
    inputs: [{
      transactionId: spent,
      index: input.previousOutpoint.index,
      amountSompi: amount,
      sequence: 0,
      sigOpCount: 0,
      prevSpkVersion: 0,
      prevSpkHex: lock,
    }],
    outputs: [{
      valueSompi: outputAmount,
      scriptVersion: 0,
      scriptHex: nextScript,
      covenant: { authorizingInput: 0, covenantId: id },
    }],
  });
  if (sighashHex !== plan.sighashHex) {
    return closed('The sighash does not commit this binding. This page does not hand the transaction and does not send KAS.');
  }
  const budget = Number(input.computeBudget);
  if (!Number.isInteger(budget) || budget < 0 || budget !== Number(plan.sigopBudget)) {
    return closed('The sigop budget is not on this input. This page does not send KAS.');
  }
  const wire = {
    version: 1,
    inputs: [{
      transactionId: spent,
      index: input.previousOutpoint.index,
      sequence: '0',
      sigOpCount: 0,
      computeBudget: budget,
      signatureScript: '',
      utxo: {
        amount: amount.toString(10),
        scriptPublicKey: versionHex(lock),
      },
    }],
    outputs: [{
      value: outputAmount.toString(10),
      scriptPublicKey: versionHex(nextScript),
      covenant: { authorizingInput: 0, covenantId: id },
    }],
    lockTime: '0',
    gas: '0',
    subnetworkId: '00'.repeat(20),
    payload: '',
  };
  const request = {
    txJsonString: JSON.stringify(wire),
    // Audit W-05: the spent covenant coin is marked p2sh when its lock is the script hash lock.
    options: { signInputs: markP2shInputs(wire, [{ index: 0, sighashType: SIGHASH_ALL }]) },
  };
  return {
    handed: true,
    reason: `This request is for the wallet that holds the coin. One input. Version 1 sigop count is 0. Sigop budget is ${budget}. Covenant id ${id}. Input ${amount.toString(10)} sompi. Output ${outputAmount.toString(10)} sompi. Fee ${fee.toString(10)} sompi. The sighash commits the binding. This page does not sign. Covex does not add a signature and does not hold the deposit. This page does not send KAS.`,
    request,
    sighashHex,
    covenantId: id,
    inputAmountSompi: amount.toString(10),
    outputAmountSompi: outputAmount.toString(10),
    feeSompi: fee.toString(10),
    sigOpCount: 0,
    sigopBudget: budget,
    signed: false,
    pageSigned: false,
    cosigned: false,
    holdsStake: false,
    signable: false,
    transactionId: '',
    sendsKas: false,
    submit: false,
    broadcast: false,
  };
}
