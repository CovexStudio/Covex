// Build the exact transaction that buys tickets. The covenant input carries the
// continuation witness and is not signed. The buyer's inputs are signed, and they
// pay the tickets plus the network fee.

import { schnorr } from '@noble/curves/secp256k1';
import { bytesToHex, hexToBytes } from './redeemer/covenantRedeemer.js';
import { calcTxSighashHex, outputScriptForAddress } from './redeemer/spendSighash.js';
import { decodeKaspaAddress, ADDRESS_VERSION } from './multiparty/kaspaAddress.js';
import { minStandardFeeForShape } from '../wallet/core/feeMass.js';
import { extractWalletSignatures } from './redeemer/walletSigner.js';
import {
  TICKET_SOMPI,
  TICKETS,
  buyPool,
  buySignatureScript,
  payloadFor,
  p2shScriptHex,
  poolFromPayload,
} from './pool10k.js';

const CHANGE_DUST = 10000n;
const P2PK_SIG_LEN = 66n;

function buyerScript(address) {
  const { version, payload } = decodeKaspaAddress(address);
  if (version !== ADDRESS_VERSION.PUBKEY) {
    throw new Error('Connect a schnorr Kaspa address. This payment is signed from that key.');
  }
  return { version: 0, scriptHex: `20${bytesToHex(payload)}ac`, xonlyHex: bytesToHex(payload) };
}

/**
 * @param {object} pool - current draw, already checked against the covenant coin
 * @param {{txid:string,index:number,amountSompi:string,scriptHex:string}} covenant
 * @param {Array<{txid:string,index:number,amountSompi:string}>} utxos
 * @param {string} buyerAddress
 * @param {bigint} count
 */
export function planTicketBuy(pool, covenant, utxos, buyerAddress, count) {
  const tickets = BigInt(count);
  if (tickets < 1n || pool.tickets + tickets > TICKETS) {
    throw new Error('That amount does not fit in the draw.');
  }
  const owner = hexToBytes(buyerScript(buyerAddress).xonlyHex);
  const next = buyPool(pool, owner, tickets);
  const payment = tickets * TICKET_SOMPI;
  const covenantScript = buySignatureScript(pool, owner, tickets);
  const nextScript = p2shScriptHex(next);
  const payload = payloadFor(next);
  const changeScript = outputScriptForAddress(buyerAddress);

  const coins = [...utxos]
    .map((utxo) => ({
      txid: String(utxo.txid || '').toLowerCase(),
      index: Number(utxo.index),
      amount: BigInt(utxo.amountSompi),
    }))
    .filter((utxo) => utxo.amount > 0n)
    .sort((a, b) => (a.amount === b.amount ? a.txid.localeCompare(b.txid) : (a.amount > b.amount ? -1 : 1)));

  const price = (selected) => {
    const inputs = [
      { sigScriptLen: BigInt(covenantScript.length), sigOps: 0n },
      ...selected.map(() => ({ sigScriptLen: P2PK_SIG_LEN, sigOps: 1n })),
    ];
    const oneOutput = minStandardFeeForShape(inputs, [35n], payload.length);
    const withChange = minStandardFeeForShape(inputs, [35n, 34n], payload.length);
    return { oneOutput, withChange };
  };

  // A purchase spends the covenant coin and exactly one payment coin.
  let chosen = null;
  let fee = 0n;
  let change = 0n;
  const singles = [...coins].sort((a, b) => (
    a.amount === b.amount ? a.txid.localeCompare(b.txid) : (a.amount < b.amount ? -1 : 1)
  ));
  for (const coin of singles) {
    const quote = price([coin]);
    let nextFee = quote.withChange;
    let nextChange = coin.amount - payment - nextFee;
    if (nextChange < 0n) {
      nextFee = quote.oneOutput;
      nextChange = coin.amount - payment - nextFee;
    }
    if (nextChange < 0n || coin.amount < payment + nextFee) continue;
    if (nextChange > 0n && nextChange < CHANGE_DUST) {
      nextFee += nextChange;
      nextChange = 0n;
    }
    if (coin.amount < payment + nextFee) continue;
    chosen = coin;
    fee = nextFee;
    change = nextChange;
    break;
  }
  if (!chosen) {
    throw new Error('The wallet does not have one coin large enough for these tickets and the network fee.');
  }
  const selected = [chosen];

  const outputs = [{ valueSompi: covenant.amount + payment, scriptVersion: 0, scriptHex: nextScript }];
  if (change > 0n) {
    outputs.push({
      valueSompi: change,
      scriptVersion: changeScript.version,
      scriptHex: changeScript.scriptHex,
    });
  }
  const buyer = buyerScript(buyerAddress);
  const inputs = [
    {
      transactionId: covenant.txid,
      index: covenant.index,
      amountSompi: covenant.amount,
      sequence: 0n,
      // Sigop 0 is over this redeem's script-unit budget. The consensus replay accepts 1.
      sigOpCount: 1,
      prevSpkVersion: 0,
      prevSpkHex: covenant.scriptHex,
      signatureScriptHex: bytesToHex(covenantScript),
    },
    ...selected.map((coin) => ({
      transactionId: coin.txid,
      index: coin.index,
      amountSompi: coin.amount,
      sequence: 0n,
      sigOpCount: 1,
      prevSpkVersion: 0,
      prevSpkHex: buyer.scriptHex,
      signatureScriptHex: '',
    })),
  ];
  return {
    inputs,
    outputs,
    payloadHex: bytesToHex(payload),
    lockTime: 0n,
    next,
    payment,
    fee,
    change,
    xonlyHex: buyer.xonlyHex,
    buyerIndexes: inputs.map((_, index) => index).slice(1),
  };
}

/**
 * A claim, draw, or return. The covenant input is unsigned. The connected
 * wallet adds one coin so the network fee has a source, then receives the change.
 */
export function planCovenantSpend({ covenant, utxos, payerAddress, outputs, payload, signatureScript, lockTime = 0n }) {
  const payer = buyerScript(payerAddress);
  const changeScript = outputScriptForAddress(payerAddress);
  const payloadHex = bytesToHex(payload);
  const scriptLen = BigInt(signatureScript.length);
  const fixed = outputs.map((output) => ({
    valueSompi: output.valueSompi,
    scriptVersion: output.scriptVersion ?? 0,
    scriptHex: output.scriptHex,
  }));
  const coins = [...utxos]
    .map((utxo) => ({
      txid: String(utxo.txid || '').toLowerCase(),
      index: Number(utxo.index),
      amount: BigInt(utxo.amountSompi),
    }))
    .filter((utxo) => utxo.amount > 0n)
    .sort((a, b) => (a.amount === b.amount ? a.txid.localeCompare(b.txid) : (a.amount > b.amount ? -1 : 1)));

  const quote = (selected, outputLens) => {
    const inputs = [
      { sigScriptLen: scriptLen, sigOps: 0n },
      ...selected.map(() => ({ sigScriptLen: P2PK_SIG_LEN, sigOps: 1n })),
    ];
    return minStandardFeeForShape(inputs, outputLens, payload.length);
  };

  let selected = [];
  let total = 0n;
  let fee = 0n;
  let change = 0n;
  for (const coin of coins) {
    selected.push(coin);
    total += coin.amount;
    const lens = [...fixed.map((output) => BigInt(output.scriptHex.length / 2)), 34n];
    fee = quote(selected, lens);
    change = total - fee;
    if (change < 0n) {
      fee = quote(selected, fixed.map((output) => BigInt(output.scriptHex.length / 2)));
      change = total - fee;
    }
    if (change >= 0n) break;
  }
  if (selected.length === 0 || total < fee || change < 0n) {
    throw new Error('The wallet needs a little KAS for the network fee.');
  }
  if (change > 0n && change < CHANGE_DUST) {
    fee += change;
    change = 0n;
  }
  const spent = [...fixed];
  if (change > 0n) {
    spent.push({
      valueSompi: change,
      scriptVersion: changeScript.version,
      scriptHex: changeScript.scriptHex,
    });
  }
  const inputs = [
    {
      transactionId: covenant.txid,
      index: covenant.index,
      amountSompi: covenant.amount,
      sequence: 0n,
      // Sigop 0 is over this redeem's script-unit budget. The consensus replay accepts 1.
      sigOpCount: 1,
      prevSpkVersion: 0,
      prevSpkHex: covenant.scriptHex,
      signatureScriptHex: bytesToHex(signatureScript),
    },
    ...selected.map((coin) => ({
      transactionId: coin.txid,
      index: coin.index,
      amountSompi: coin.amount,
      sequence: 0n,
      sigOpCount: 1,
      prevSpkVersion: 0,
      prevSpkHex: payer.scriptHex,
      signatureScriptHex: '',
    })),
  ];
  return {
    inputs,
    outputs: spent,
    payloadHex,
    lockTime,
    fee,
    change,
    xonlyHex: payer.xonlyHex,
    buyerIndexes: inputs.map((_, index) => index).slice(1),
  };
}

// Covex Wallet parseSafeJsonTx/splitScriptPublicKey reads scriptPublicKey as
// one hex string: 4-digit version then the script. An object here becomes
// "[object Object]" and the wallet refuses to sign.
export function packedScriptPublicKey(version, scriptHex) {
  if (scriptHex && typeof scriptHex === 'object') {
    const inner = scriptHex.scriptPublicKey ?? scriptHex.script ?? '';
    return packedScriptPublicKey(scriptHex.version ?? version, inner);
  }
  const v = Number(version) || 0;
  if (!Number.isInteger(v) || v < 0 || v > 0xffff) {
    throw new Error('script version is not a u16');
  }
  const prefix = v.toString(16).padStart(4, '0');
  const script = String(scriptHex || '').trim().toLowerCase().replace(/^0x/, '');
  if (!script || !/^(?:[0-9a-f]{2})*$/.test(script)) {
    throw new Error('scriptPublicKey is not hex');
  }
  if (script.startsWith(prefix) && script.length > 4) return script;
  return `${prefix}${script}`;
}

export function walletTxJson(plan) {
  return JSON.stringify({
    version: 0,
    lockTime: String(plan.lockTime ?? 0),
    gas: '0',
    subnetworkId: '00'.repeat(20),
    payload: plan.payloadHex || '',
    inputs: plan.inputs.map((input) => ({
      transactionId: input.transactionId,
      index: input.index,
      previousOutpoint: { transactionId: input.transactionId, index: input.index },
      sequence: String(input.sequence ?? 0),
      sigOpCount: input.sigOpCount,
      signatureScript: input.signatureScriptHex || '',
      utxo: {
        amount: String(input.amountSompi),
        scriptPublicKey: packedScriptPublicKey(input.prevSpkVersion, input.prevSpkHex),
      },
    })),
    outputs: plan.outputs.map((output) => ({
      value: String(output.valueSompi),
      scriptPublicKey: packedScriptPublicKey(output.scriptVersion, output.scriptHex),
    })),
  });
}

export function sighashFor(plan, index) {
  return calcTxSighashHex({
    version: 0,
    inputs: plan.inputs,
    outputs: plan.outputs,
    lockTime: plan.lockTime || 0n,
    payloadHex: plan.payloadHex,
    inputIndex: index,
  });
}

export function restTransaction(plan, signatures) {
  const byIndex = new Map(
    (signatures || []).map((sig) => [Number(sig.index), String(sig.signature_hex || '').toLowerCase()]),
  );
  const buyer = new Set((plan.buyerIndexes || []).map((index) => Number(index)));
  const p2shIndex = plan.p2shCheckSigIndex == null ? -1 : Number(plan.p2shCheckSigIndex);
  return {
    allowOrphan: false,
    transaction: {
      version: 0,
      lockTime: Number(plan.lockTime || 0),
      gas: 0,
      subnetworkId: '00'.repeat(20),
      payload: plan.payloadHex || '',
      inputs: plan.inputs.map((input, index) => {
        const walletSig = byIndex.get(index);
        let signatureScript = String(input.signatureScriptHex || '');
        const isBuyer = buyer.size ? buyer.has(index) : !signatureScript;
        if (index === p2shIndex) {
          if (!walletSig || !/^[0-9a-f]{128}$/.test(walletSig)) {
            throw new Error(`The wallet did not sign input ${index}.`);
          }
          if (!signatureScript) {
            throw new Error(`Input ${index} is missing its redeem script.`);
          }
          signatureScript = `41${walletSig}01${signatureScript}`;
        } else if (isBuyer) {
          if (!walletSig || !/^[0-9a-f]{128}$/.test(walletSig)) {
            throw new Error(`The wallet did not sign input ${index}.`);
          }
          signatureScript = `41${walletSig}01`;
        } else if (!signatureScript) {
          throw new Error(`Input ${index} is missing its signature script.`);
        }
        return {
          previousOutpoint: { transactionId: input.transactionId, index: input.index },
          signatureScript,
          sequence: Number(input.sequence || 0),
          sigOpCount: input.sigOpCount,
        };
      }),
      outputs: plan.outputs.map((output) => ({
        amount: output.valueSompi.toString(),
        scriptPublicKey: { version: output.scriptVersion, scriptPublicKey: output.scriptHex },
      })),
    },
  };
}

export function signaturesFromWallet(signed, plan) {
  const indexes = [...new Set([
    ...(plan.buyerIndexes || []),
    ...(plan.p2shCheckSigIndex == null ? [] : [plan.p2shCheckSigIndex]),
  ].map((index) => Number(index)))];
  const extracted = extractWalletSignatures(signed, indexes, plan.xonlyHex);
  for (const sig of extracted) {
    const digest = sighashFor(plan, sig.index);
    if (!schnorr.verify(hexToBytes(sig.signature_hex), hexToBytes(digest), hexToBytes(plan.xonlyHex))) {
      throw new Error('The wallet signed a different payment. Nothing was submitted.');
    }
  }
  return extracted;
}

export function readCarriedPool(payloadHex, scriptHex) {
  const pool = poolFromPayload(hexToBytes(payloadHex));
  if (p2shScriptHex(pool) !== String(scriptHex || '').toLowerCase()) {
    throw new Error('The coin script does not match the carried draw state.');
  }
  return pool;
}
