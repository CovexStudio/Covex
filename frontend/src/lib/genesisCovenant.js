import { assertOpcodeOperation } from './opcodePolicy.js';
// Covenant id and the unsigned version-1 state funding transaction.
// The id is blake2b-256 keyed with "CovenantID" over the funding outpoint and
// each authorized output's index, value, and script. The binding is not hashed.
// This module does not broadcast and does not invent a transaction id.

import { blake2b } from '@noble/hashes/blake2b';
import { normalizeScriptHex, p2shLockHex } from './kaspaScript.js';
import { calcTxSighashHex } from './redeemer/spendSighash.js';

// After Toccata the script element limit is 1,000,000 bytes (R1-G4, build ask).
export const SCRIPT_ELEMENT_LIMIT = 1_000_000;

// The probe redeem whose spend the engine runs in
// state_output_spend_returns_a_coin. A different program stays unsigned.
export const TESTED_STATE_REDEEM_HEX = '760481876f37876375516951676a68';

// Local engine fixture, not a mainnet transaction. Outpoint is 32 bytes of
// 0x11, index 0, one output of 900 sompi, the probe redeem above.
// Pinned by covex-toccata-engine state_output_spend_returns_a_coin.
export const STATE_OUTPUT_GOLDEN_ID = 'a5c471589c8f9b9db13e270200efd139eaed6d9672cd520143ce1989bf37ef0d';

const COVENANT_ID_KEY = new TextEncoder().encode('CovenantID');

function bytesToHex(bytes) {
  let out = '';
  for (let i = 0; i < bytes.length; i += 1) out += bytes[i].toString(16).padStart(2, '0');
  return out;
}

function hexToBytes(hex) {
  const text = normalizeScriptHex(hex);
  const out = new Uint8Array(text.length / 2);
  for (let i = 0; i < out.length; i += 1) out[i] = Number.parseInt(text.slice(i * 2, i * 2 + 2), 16);
  return out;
}

function u16le(n) {
  const b = new Uint8Array(2);
  new DataView(b.buffer).setUint16(0, Number(n), true);
  return b;
}

function u32le(n) {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setUint32(0, Number(n) >>> 0, true);
  return b;
}

function u64le(n) {
  const b = new Uint8Array(8);
  new DataView(b.buffer).setBigUint64(0, BigInt(n), true);
  return b;
}

function concat(...parts) {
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

function fail(message) {
  throw new Error(message);
}

function asHexId(value, label) {
  const text = normalizeScriptHex(value);
  if (!/^[0-9a-f]{64}$/.test(text)) fail(`${label} must be 32 bytes.`);
  return text;
}

function whole(value, label) {
  if (typeof value === 'bigint') {
    if (value < 0n || value > 0xffffffffffffffffn) fail(`${label} is out of range.`);
    return value;
  }
  const text = String(value ?? '').trim();
  if (!/^\d+$/.test(text)) fail(`${label} must be a whole number.`);
  return BigInt(text);
}

/** 35-byte state output script, or empty when the program does not fit one element. */
export function stateOutputScriptHex(redeemHex) {
  const text = normalizeScriptHex(redeemHex);
  if (!text || text.length % 2 !== 0 || !/^[0-9a-f]+$/.test(text)) return '';
  const bytes = text.length / 2;
  if (bytes < 1 || bytes > SCRIPT_ELEMENT_LIMIT) return '';
  return p2shLockHex(hexToBytes(text));
}

/**
 * Genesis covenant id. `outputs` is the authorized set only. A change output
 * with no binding is not included. This does not read a node.
 */
export function genesisCovenantId({ txid, index, outputs }) {
  const id = asHexId(txid, 'The funding transaction id');
  const at = Number(index);
  if (!Number.isInteger(at) || at < 0 || at > 0xffffffff) fail('The funding output index is not a whole number.');
  if (!Array.isArray(outputs) || outputs.length < 1 || outputs.length > 8) {
    fail('A state output list is 1 to 8 outputs.');
  }
  const parts = [hexToBytes(id), u32le(at), u64le(outputs.length)];
  outputs.forEach((output, ordinal) => {
    const outputIndex = Number(output?.index === undefined || output?.index === null ? ordinal : output.index);
    if (!Number.isInteger(outputIndex) || outputIndex < 0 || outputIndex > 0xffffffff) {
      fail('An output index is not a whole number.');
    }
    const script = normalizeScriptHex(output?.scriptHex);
    if (!script || script.length % 2 !== 0 || !/^[0-9a-f]+$/.test(script)) fail('An output script must be even hex.');
    const version = Number(output?.scriptVersion === undefined || output?.scriptVersion === null ? 0 : output.scriptVersion);
    if (!Number.isInteger(version) || version < 0 || version > 0xffff) fail('An output script version is out of range.');
    const raw = hexToBytes(script);
    parts.push(u32le(outputIndex), u64le(whole(output?.valueSompi, 'An output value')), u16le(version), u64le(raw.length), raw);
  });
  return bytesToHex(blake2b(concat(...parts), { dkLen: 32, key: COVENANT_ID_KEY }));
}

/** A version-0 send to a script hash locks KAS. It does not create a state coin. */
export function plainSendCreatesStateCoin(tx) {
  const version = Number(tx?.version);
  const binding = tx?.outputs?.[0]?.covenant;
  const id = String(binding?.covenantId || '');
  return version === 1
    && binding?.authorizingInput === 0
    && /^[0-9a-f]{64}$/.test(id);
}

/**
 * Unsigned version-1 funding transaction. One input, one state output.
 * The covenant binding is on that output. The id is shown only when the
 * caller has seen the outpoint on a node. submit is always false.
 */
export function buildStateFunding({ redeemHex, funding, feeSompi = 10000, seenOnNode = false, attachLater = false }) {
  if (attachLater === true) {
    fail('The wallet must not fund first and attach the binding later. A plain send locks KAS and does not create a state coin. This page does not send KAS.');
  }
  if (seenOnNode !== true) {
    fail('This page does not show a covenant id until the node returns that outpoint.');
  }
  const stateScript = stateOutputScriptHex(redeemHex);
  if (!stateScript) {
    fail('This program does not fit one script element. This page does not build that transaction.');
  }
  assertOpcodeOperation(normalizeScriptHex(redeemHex),{network:'mainnet',operation:'construct'});
  const txid = asHexId(funding?.txid, 'The funding transaction id');
  const index = Number(funding?.index);
  if (!Number.isInteger(index) || index < 0 || index > 0xffffffff) fail('The funding output index is not a whole number.');
  const amount = whole(funding?.amountSompi, 'The funding coin');
  const fee = whole(feeSompi, 'The fee');
  if (fee <= 0n || amount <= fee) fail('The funding coin does not cover the fee.');
  const prev = normalizeScriptHex(funding?.scriptHex);
  if (!prev || prev.length % 2 !== 0 || !/^[0-9a-f]+$/.test(prev)) fail('The funding coin has no script.');
  const outputValue = amount - fee;
  const covenantId = genesisCovenantId({
    txid,
    index,
    outputs: [{ index: 0, valueSompi: outputValue, scriptHex: stateScript, scriptVersion: 0 }],
  });
  const tested = normalizeScriptHex(redeemHex) === TESTED_STATE_REDEEM_HEX;
  const transaction = {
    version: 1,
    lockTime: '0',
    gas: '0',
    subnetworkId: '00'.repeat(20),
    payload: '',
    inputs: [{
      previousOutpoint: { transactionId: txid, index },
      signatureScript: '',
      sequence: '0',
      sigOpCount: 0,
      utxo: {
        amount: amount.toString(),
        scriptPublicKey: {
          version: Number(funding?.scriptVersion || 0),
          scriptPublicKey: prev,
        },
      },
    }],
    outputs: [{
      amount: outputValue.toString(),
      scriptPublicKey: { version: 0, scriptPublicKey: stateScript },
      covenant: { authorizingInput: 0, covenantId },
    }],
  };
  if (!plainSendCreatesStateCoin(transaction)) {
    fail('This transaction does not carry the covenant binding. This page does not send KAS.');
  }
  const sighashHex = calcTxSighashHex({
    version: 1,
    inputIndex: 0,
    lockTime: 0,
    payloadHex: '',
    inputs: [{
      transactionId: txid,
      index,
      amountSompi: amount,
      sequence: 0,
      sigOpCount: 0,
      prevSpkVersion: Number(funding?.scriptVersion || 0),
      prevSpkHex: prev,
    }],
    outputs: [{
      valueSompi: outputValue,
      scriptVersion: 0,
      scriptHex: stateScript,
      covenant: { authorizingInput: 0, covenantId },
    }],
  });
  return {
    version: 1,
    covenantId,
    stateScriptHex: stateScript,
    outputIndex: 0,
    outputValueSompi: outputValue.toString(),
    feeSompi: fee.toString(),
    sighashHex,
    testedSpend: tested,
    signable: tested,
    submit: false,
    sendsKas: false,
    transaction,
  };
}
