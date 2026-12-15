// Unsigned successor of one live covenant coin.
// The code after 0x6c stays. Only the state bytes between 0x6b and 0x6c change.
// The output binding is the covenant id of the coin being spent.
// Version-1 inputs carry sigop count 0. One signature operation is 10
// compute-budget units (1000 grams / 100). The sighash commits the binding.
// This module does not sign, broadcast, or invent a transaction id.

import { normalizeScriptHex, p2shLockHex } from './kaspaScript.js';
import { calcTxSighashHex } from './redeemer/spendSighash.js';
import { redeemSigOpCount } from './covenantRail.js';
import { pushData } from './redeemer/covenantRedeemer.js';
import { massAndSizeForShape } from '../wallet/core/feeMass.js';
import { MAX_BLOCK_MASS } from './scriptMass.js';
import {
  STATE_OUTPUT_GOLDEN_ID,
  TESTED_STATE_REDEEM_HEX,
} from './genesisCovenant.js';

// One script element after Toccata holds up to 1,000,000 bytes (R1-G4).
export const NEXT_REDEEM_LIMIT = 1_000_000;

const OPEN = 0x6b;
const CLOSE = 0x6c;
// kaspa-consensus-core mass_per_sig_op is 1000 grams.
// A version-1 compute-budget unit is 100 grams, so one sigop is 10 units.
export const SIGOP_BUDGET_PER_OP = 10;
const MAX_BUDGET = 65535;
const MAX_U64 = 0xffffffffffffffffn;

// The known mainnet output is not unspent and has no revealed script.
const KNOWN_SPENT_TX = 'b33958b97a87128feb27231dfbf1650b3fdc8aaf5fa794121fa2f443768dde7f';
const KNOWN_SPENT_ID = 'c529b877249a830b9c93b1ba0104e994e39c65302085dd2ae85b127b3026f8f8';
const LOCAL_ID = '07'.repeat(32);

function closed(reason) {
  return {
    built: false,
    reason,
    covenantId: '',
    redeemHex: '',
    tailHex: '',
    stateHex: '',
    outputScriptHex: '',
    inputAmountSompi: '',
    outputAmountSompi: '',
    feeSompi: '',
    sigOpCount: 0,
    sigopBudget: 0,
    mass: '0',
    sighashHex: '',
    transactionId: '',
    sendsKas: false,
    submit: false,
    broadcast: false,
    signable: false,
    transaction: null,
  };
}

function hexOf(bytes) {
  let out = '';
  for (let i = 0; i < bytes.length; i += 1) out += bytes[i].toString(16).padStart(2, '0');
  return out;
}

function bytesOf(hex) {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i += 1) out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

function evenHex(raw) {
  const hex = normalizeScriptHex(raw);
  if (!hex || hex.length % 2 !== 0 || !/^[0-9a-f]+$/.test(hex)) return '';
  return hex;
}

function hexId(raw) {
  const id = normalizeScriptHex(raw);
  return /^[0-9a-f]{64}$/.test(id) ? id : '';
}

function isLock(hex) {
  return hex.length === 70 && hex.startsWith('aa20') && hex.endsWith('87');
}

function money(value) {
  if (typeof value === 'number' || value == null) return null;
  if (typeof value === 'bigint') {
    if (value < 0n || value > MAX_U64) return null;
    return value;
  }
  const text = String(value).trim();
  if (!/^\d+$/.test(text)) return null;
  const n = BigInt(text);
  if (n > MAX_U64) return null;
  return n;
}

function concat(parts) {
  let len = 0;
  for (const part of parts) len += part.length;
  const out = new Uint8Array(len);
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

/** Length-prefixed state. A size that runs off the slice is not a layout. */
function prefixesOf(state) {
  const prefixes = [];
  let at = 0;
  while (at < state.length) {
    const size = state[at];
    if (size < 1 || size > 75 || at + 1 + size > state.length) return null;
    prefixes.push(size);
    at += 1 + size;
  }
  return prefixes;
}

function walkPrefix(bytes) {
  if (bytes.length === 0 || bytes[0] !== OPEN) return null;
  let at = 1;
  while (at < bytes.length && bytes[at] !== CLOSE) {
    const size = bytes[at];
    if (size < 1 || size > 75 || at + 1 + size >= bytes.length) return { broken: true };
    at += 1 + size;
  }
  if (at >= bytes.length || bytes[at] !== CLOSE) return { broken: true };
  return { state: bytes.slice(1, at), end: at, tail: bytes.slice(at + 1) };
}

/**
 * Build the unsigned version-1 output that spends this coin.
 * `nextStateHex` is the new bytes between 0x6b and 0x6c. The length prefixes
 * stay. The code after 0x6c stays. A coin that is not live is refused.
 */
export function buildNextOutput({
  live = false,
  covenantId = '',
  txid = '',
  index = 0,
  amountSompi = '',
  lockHex = '',
  redeemHex = '',
  span = null,
  nextStateHex = '',
  feeSompi = '',
} = {}) {
  const id = hexId(covenantId);
  const spent = hexId(txid);
  if (id === KNOWN_SPENT_ID || spent === KNOWN_SPENT_TX) {
    return closed('This coin is not unspent and has no revealed script. This page does not build the next output and does not send KAS.');
  }
  if (id === STATE_OUTPUT_GOLDEN_ID || id === LOCAL_ID || spent === '11'.repeat(32)) {
    return closed('This id is the local fixture. It is not the covenant id of a live coin. This page does not build the next output and does not send KAS.');
  }
  if (live !== true) {
    return closed('This coin is not live. A missing second read is not a live coin. This page does not build the next output and does not send KAS.');
  }
  if (!id || !spent) {
    return closed('This coin is not live. A covenant id and an outpoint are required. This page does not build the next output and does not send KAS.');
  }
  const at = Number(index);
  if (!Number.isInteger(at) || at < 0 || at > 0xffffffff) {
    return closed('The output index is not a whole number. This page does not build the next output and does not send KAS.');
  }
  const amount = money(amountSompi);
  if (amount === null) {
    return closed('The amount must be a decimal string of sompi. This page does not send KAS.');
  }
  const fee = money(feeSompi);
  if (fee === null || fee <= 0n) {
    return closed('The fee must be a decimal string of sompi. This page does not send KAS.');
  }
  if (fee >= amount) {
    return closed('The fee leaves no output amount. This page does not send KAS.');
  }
  const lock = evenHex(lockHex);
  const redeem = evenHex(redeemHex);
  if (!redeem) {
    return closed('There is no revealed script, so the state prefix is not visible. This page does not build the next output and does not send KAS.');
  }
  if (isLock(redeem) || redeem === TESTED_STATE_REDEEM_HEX) {
    const why = isLock(redeem)
      ? 'This output is a P2SH lock and the redeem is not on this page, so the state inside it is not visible.'
      : 'This revealed script has no state prefix. This page does not invent one.';
    return closed(`${why} This page does not build the next output and does not send KAS.`);
  }
  if (!lock || p2shLockHex(bytesOf(redeem)) !== lock) {
    return closed('The revealed script does not hash to this lock. This page does not build the next output and does not send KAS.');
  }
  const walked = walkPrefix(bytesOf(redeem));
  if (!walked || walked.broken) {
    const why = bytesOf(redeem)[0] === OPEN
      ? 'This script does not close the state prefix. This page does not invent the missing bytes.'
      : 'This revealed script has no state prefix. This page does not invent one.';
    return closed(`${why} This page does not build the next output and does not send KAS.`);
  }
  if (span && typeof span === 'object') {
    const offset = Number(span.offset);
    const len = Number(span.len);
    if (!Number.isInteger(offset) || !Number.isInteger(len) || offset !== 1 || offset + len !== walked.end) {
      return closed('The compiler span does not match this state prefix. This page does not build the next output and does not send KAS.');
    }
  }
  const rawNext = String(nextStateHex ?? '').trim();
  const nextHex = rawNext === '' ? '' : evenHex(rawNext);
  if (rawNext !== '' && !nextHex) {
    return closed('The next state is not even hex. This page does not build the next output and does not send KAS.');
  }
  const nextState = nextHex ? bytesOf(nextHex) : new Uint8Array(0);
  const before = prefixesOf(walked.state);
  const after = prefixesOf(nextState);
  if (!before || !after || before.join(',') !== after.join(',')) {
    return closed('The next state uses a different layout. This page does not build the next output and does not send KAS.');
  }
  const nextRedeem = concat([Uint8Array.of(OPEN), nextState, Uint8Array.of(CLOSE), walked.tail]);
  if (nextRedeem.length < 1 || nextRedeem.length > NEXT_REDEEM_LIMIT) {
    return closed('This program does not fit one script element. This page does not build that transaction.');
  }
  let spentOps = 0;
  let nextOps = 0;
  try {
    spentOps = redeemSigOpCount(bytesOf(redeem));
    nextOps = redeemSigOpCount(nextRedeem);
  } catch {
    return closed('This redeem declares more signature operations than one input can carry. This page does not build the next output and does not send KAS.');
  }
  if (spentOps !== nextOps) {
    return closed('The next script changes the signature operations. This page does not build the next output and does not send KAS.');
  }
  const budget = nextOps * SIGOP_BUDGET_PER_OP;
  if (budget > MAX_BUDGET) {
    return closed('This sigop budget does not fit a version-1 input. This page does not build the next output and does not send KAS.');
  }
  const { mass } = massAndSizeForShape(
    [{ sigScriptLen: pushData(nextRedeem).length, sigOps: nextOps }],
    [35],
    0,
  );
  if (mass > MAX_BLOCK_MASS) {
    return closed(`This sigop budget is past the block mass. Block mass is ${MAX_BLOCK_MASS.toString()}. This page does not build the next output and does not send KAS.`);
  }
  const outputValue = amount - fee;
  const outputScript = p2shLockHex(nextRedeem);
  const feeText = fee.toString(10);
  const inputText = amount.toString(10);
  const outputText = outputValue.toString(10);
  const transaction = {
    version: 1,
    lockTime: '0',
    gas: '0',
    subnetworkId: '00'.repeat(20),
    payload: '',
    inputs: [{
      previousOutpoint: { transactionId: spent, index: at },
      signatureScript: '',
      sequence: '0',
      sigOpCount: 0,
      computeBudget: budget,
      utxo: {
        amount: inputText,
        scriptPublicKey: { version: 0, scriptPublicKey: lock },
      },
    }],
    outputs: [{
      amount: outputText,
      scriptPublicKey: { version: 0, scriptPublicKey: outputScript },
      covenant: { authorizingInput: 0, covenantId: id },
    }],
  };
  const sighashHex = calcTxSighashHex({
    version: 1,
    inputIndex: 0,
    lockTime: 0,
    payloadHex: '',
    inputs: [{
      transactionId: spent,
      index: at,
      amountSompi: amount,
      sequence: 0,
      sigOpCount: 0,
      prevSpkVersion: 0,
      prevSpkHex: lock,
    }],
    outputs: [{
      valueSompi: outputValue,
      scriptVersion: 0,
      scriptHex: outputScript,
      covenant: { authorizingInput: 0, covenantId: id },
    }],
  });
  const tailHex = hexOf(walked.tail);
  const stateHex = hexOf(nextState);
  return {
    built: true,
    reason: `The next output keeps the code after the state prefix. Covenant id ${id}. Input ${inputText} sompi. Output ${outputText} sompi. Fee ${feeText} sompi. Version 1 input sigop count is 0. Sigop budget is ${budget}. Compute mass ${mass.toString()}. Block mass ${MAX_BLOCK_MASS.toString()}. The sighash commits the binding. This page does not sign and does not send KAS.`,
    covenantId: id,
    redeemHex: hexOf(nextRedeem),
    tailHex,
    stateHex,
    outputScriptHex: outputScript,
    inputAmountSompi: inputText,
    outputAmountSompi: outputText,
    feeSompi: feeText,
    sigOpCount: 0,
    sigopBudget: budget,
    mass: mass.toString(),
    sighashHex,
    transactionId: '',
    sendsKas: false,
    submit: false,
    broadcast: false,
    signable: false,
    transaction,
  };
}
