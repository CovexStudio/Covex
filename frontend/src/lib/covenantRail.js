// Site rail for a redeem Kaspa can lock as P2SH.
// The author names the witness fields and every output. This module builds the
// signature script, the sighash, and the transaction the page submits after
// Covex Wallet signs. It does not invent a signature, a preimage, or a proof,
// and it does not turn a #[covenant] template into a P2SH lock.

import { schnorr } from '@noble/curves/secp256k1';
import { pushData } from './redeemer/covenantRedeemer.js';
import { calcTxSighashHex } from './redeemer/spendSighash.js';
import { normalizeScriptHex, p2shLockHex } from './kaspaScript.js';
import { p2shAddressFromRedeem } from './studio/deadmanScript.js';
import { minStandardFeeForShape } from '../wallet/core/feeMass.js';

export const SITE_SPEND_SENTENCE = 'Kaspa runs every opcode in this script together. Name the witness and the outputs. The key in your wallet signs a signature slot when that slot is that key. A script that needs a different key, a preimage, or a proof does not pass on this page.';
export const SITE_PROOF_SENTENCE = 'This page does not build the proof.';

const MAX_FIELDS = 12;
const MAX_OUTPUTS = 8;
const MAX_REDEEM = 10_000;
const ELEMENT_LIMIT = 1_000_000;
const MAX_PUSH = ELEMENT_LIMIT;
// A redeem push Kaspa accepts before the larger element limit. A longer program
// can compile and still cannot be the script inside a state output.
const SCRIPT_PUSH_LIMIT = 520;

function fail(message) {
  const error = new Error(message);
  error.rail = true;
  throw error;
}

function bytesToHex(bytes) {
  let out = '';
  for (let i = 0; i < bytes.length; i += 1) out += bytes[i].toString(16).padStart(2, '0');
  return out;
}

function hexToBytes(hex, label) {
  const text = normalizeScriptHex(hex);
  if (!text || text.length % 2 !== 0 || !/^[0-9a-f]+$/.test(text)) fail(`${label} must be an even number of hex bytes.`);
  const out = new Uint8Array(text.length / 2);
  for (let i = 0; i < out.length; i += 1) out[i] = Number.parseInt(text.slice(i * 2, i * 2 + 2), 16);
  return out;
}

function concat(parts) {
  const len = parts.reduce((sum, part) => sum + part.length, 0);
  const out = new Uint8Array(len);
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

function sompi(value, label) {
  const text = String(value ?? '').trim();
  if (!/^\d+$/.test(text)) fail(`${label} must be a whole number of sompi.`);
  const n = BigInt(text);
  if (n <= 0n) fail(`${label} must be greater than zero.`);
  return n;
}

/** A #[covenant] program, or one that reads covenant state, is not this P2SH redeem. */
export function isCovenantTemplate(source) {
  return /#\[\s*covenant\b|readInputState\b|validateOutputState\b|OpInputCovenantId\b|OpCov(?:Input|Output)/.test(String(source || ''));
}

export function asksForProof(source) {
  return /g16\s*\.\s*verify\b|r0\s*\.\s*succinct\s*\.\s*(?:\w+\s*\.\s*)?verify\b/.test(String(source || ''));
}

/** The constructor list. An entry argument is not a pin: the spender supplies it. */
function constructorParams(source) {
  const head = /contract\s+\w+\s*\(([^)]*)\)/.exec(String(source || ''));
  return head ? head[1] : '';
}

/**
 * True when the proof check uses a key the creator fixed at compile time.
 * Groth16 pins verifyingKey. RISC Zero Groth16 (r0.g16.verify) pins imageId.
 * RISC Zero Succinct pins imageId and controlId.
 * Covex does not supply the circuit behind that key.
 */
export function creatorCircuitPinned(source) {
  const text = String(source || '');
  const params = constructorParams(text);
  if (/r0\s*\.\s*g16\s*\.\s*verify\b/.test(text)) return /\bimageId\b/.test(params);
  if (/g16\s*\.\s*verify\b/.test(text)) return /\bverifyingKey\b/.test(params);
  if (/r0\s*\.\s*succinct\s*\.\s*verify\b/.test(text)) {
    return /\bimageId\b/.test(params) && /\bcontrolId\b/.test(params);
  }
  return false;
}

export function classifyRail(source, artifact) {
  const scriptHex = normalizeScriptHex(artifact?.script_hex || '');
  if (isCovenantTemplate(source)) {
    const bytes = scriptHex.length / 2;
    const measured = bytes ? ` The compiled program is ${bytes} ${bytes === 1 ? 'byte' : 'bytes'}.` : '';
    const over = bytes > ELEMENT_LIMIT ? ` That is past the ${ELEMENT_LIMIT}-byte element limit.` : '';
    const even = bytes > 0 && scriptHex.length % 2 === 0 && /^[0-9a-f]+$/.test(scriptHex);
    const stateScriptHex = even && bytes <= SCRIPT_PUSH_LIMIT
      ? p2shLockHex(hexToBytes(scriptHex, 'The compiled program'))
      : '';
    return {
      program: 'template',
      fundable: false,
      scriptHex,
      lockScriptHex: '',
      stateScriptHex,
      address: '',
      sentence: stateScriptHex
        ? `This is a covenant pattern. Covex does not lock KAS to its bytecode hash.${measured} The state output script is on this page. It is not a kaspa address. A plain send does not create the state coin. The covenant id needs the funding outpoint. This page does not create that outpoint and does not send KAS.`
        : `This is a covenant pattern. Covex does not lock KAS to its bytecode hash.${measured}${over} A page can describe the program. The state coin is a different output, and this page does not build that transaction.`,
    };
  }
  if (!scriptHex) {
    return {
      program: 'empty',
      fundable: false,
      scriptHex: '',
      lockScriptHex: '',
      address: '',
      sentence: 'Accept a script first. SilverScript compiles through the pinned compiler. The opcode editor accepts opcode names and any even redeem Kaspa can lock.',
    };
  }
  const redeem = hexToBytes(scriptHex, 'The redeem script');
  if (redeem.length > MAX_REDEEM) fail('The redeem script is too large to lock from this page.');
  return {
    program: 'p2sh',
    fundable: false,
    scriptHex,
    lockScriptHex: p2shLockHex(redeem),
    address: p2shAddressFromRedeem(redeem),
    sentence: asksForProof(source)
      ? (creatorCircuitPinned(source)
        ? 'This redeem asks Kaspa to check a proof for the key fixed in this script. The creator connects the circuit and the prover. This page does not build that proof. A compile is not a checked proof. Fund it with Deploy on Kaspa, or send KAS to the address below to lock it to this script.'
        : 'This redeem asks Kaspa to check a proof, and the verifying key arrives with the spend. The spender can connect a different circuit. Put that key in the contract constructor. This page does not build that proof. A compile is not a checked proof. Fund it with Deploy on Kaspa, or send KAS to the address below to lock it to this script.')
      : 'This redeem can be the lock. Fund it with Deploy on Kaspa, or send KAS to the address below to lock it to this script. Kaspa checks the script on every spend.',
  };
}

const SIG_ONE = new Set([0xab, 0xac, 0xad, 0xd7, 0xd8]);
const SIG_MULTI = new Set([0xa9, 0xae, 0xaf]);

/** Signature operations in the redeem. Multisig uses the small integer before it, or 20. */
export function redeemSigOpCount(redeem) {
  const bytes = redeem instanceof Uint8Array ? redeem : hexToBytes(redeem, 'The redeem script');
  let count = 0;
  let i = 0;
  let last = 0x00;
  while (i < bytes.length) {
    const op = bytes[i];
    if (op >= 1 && op <= 75) {
      if (i + 1 + op > bytes.length) break;
      i += 1 + op;
      last = op;
      continue;
    }
    if (op === 0x4c || op === 0x4d || op === 0x4e) {
      const width = op === 0x4c ? 1 : op === 0x4d ? 2 : 4;
      if (i + 1 + width > bytes.length) break;
      let len = 0;
      for (let b = 0; b < width; b += 1) len += bytes[i + 1 + b] << (8 * b);
      if (i + 1 + width + len > bytes.length) break;
      i += 1 + width + len;
      last = op;
      continue;
    }
    if (SIG_ONE.has(op)) count += 1;
    else if (SIG_MULTI.has(op)) count += (last >= 0x51 && last <= 0x60) ? last - 0x50 : 20;
    last = op;
    i += 1;
  }
  if (count > 255) fail('This redeem declares more signature operations than one input can carry.');
  return count;
}

function signaturePush() {
  const payload = new Uint8Array(65);
  payload[64] = 0x01;
  return concat([Uint8Array.of(0x41), payload]);
}

/**
 * Build the P2SH satisfier. Data fields are pushed in listed order, first field
 * first. Each signature field is a 65-byte slot the wallet must replace.
 * Returns the script and the slot offsets inside it.
 */
export function buildWitness({ redeemHex, fields, values }) {
  const redeem = hexToBytes(redeemHex, 'The redeem script');
  if (redeem.length === 0 || redeem.length > MAX_REDEEM) fail('The redeem script is empty or too large.');
  const list = Array.isArray(fields) ? fields : [];
  if (list.length > MAX_FIELDS) fail(`An interface can name at most ${MAX_FIELDS} witness fields.`);
  const parts = [];
  const slots = [];
  let cursor = 0;
  list.forEach((field, index) => {
    const kind = field?.kind;
    if (kind === 'signature') {
      const push = signaturePush();
      slots.push({ index, start: cursor + 1, length: 65 });
      parts.push(push);
      cursor += push.length;
      return;
    }
    if (kind !== 'data') fail(`Witness field ${index + 1} must be data or a signature.`);
    const raw = hexToBytes(values?.[field.id], field.label || `Witness field ${index + 1}`);
    if (raw.length > MAX_PUSH) fail(`${field.label || 'A witness field'} is longer than ${MAX_PUSH} bytes.`);
    const push = pushData(raw);
    parts.push(push);
    cursor += push.length;
  });
  const redeemPush = pushData(redeem);
  parts.push(redeemPush);
  return {
    signatureScriptHex: bytesToHex(concat(parts)),
    signatureSlots: slots,
    redeemHex: bytesToHex(redeem),
  };
}

/**
 * A spend that pays exactly the outputs the author named.
 * inputSompi = sum(outputs) + feeSompi. No change output is added.
 */
export function planSiteSpend({ redeemHex, fields, values, outputs, inputSompi, feeSompi }) {
  const witness = buildWitness({ redeemHex, fields, values });
  const rows = Array.isArray(outputs) ? outputs : [];
  if (rows.length === 0) fail('Name every output this spend pays.');
  if (rows.length > MAX_OUTPUTS) fail(`An interface can name at most ${MAX_OUTPUTS} outputs.`);
  const built = rows.map((row, index) => {
    const script = hexToBytes(row.scriptHex, row.label || `Output ${index + 1}`);
    if (script.length > MAX_REDEEM) fail(`Output ${index + 1} script is too large.`);
    return {
      valueSompi: sompi(row.amountSompi, row.label || `Output ${index + 1}`),
      scriptHex: bytesToHex(script),
    };
  });
  const paid = built.reduce((sum, row) => sum + row.valueSompi, 0n);
  const fee = sompi(feeSompi, 'The network fee');
  const input = sompi(inputSompi, 'The locked coin');
  if (paid + fee !== input) fail('The outputs plus the network fee must equal the locked coin.');
  return {
    ...witness,
    inputs: [{
      amountSompi: input,
      signatureScriptHex: witness.signatureScriptHex,
      signatureSlots: witness.signatureSlots,
    }],
    outputs: built,
    feeSompi: fee,
  };
}

/** Write a 64-byte Schnorr signature into every named slot. The sighash byte stays 0x01. */
export function applyWalletSignature(scriptHex, slots, signatureHex) {
  const sig = String(signatureHex || '').trim().toLowerCase().replace(/^0x/, '');
  if (!/^[0-9a-f]{128}$/.test(sig) || /^0+$/.test(sig)) fail('The wallet did not return a signature.');
  const bytes = hexToBytes(scriptHex, 'The witness');
  const list = Array.isArray(slots) ? slots : [];
  if (list.length === 0) return bytesToHex(bytes);
  for (const slot of list) {
    const start = Number(slot?.start);
    if (!Number.isInteger(start) || start < 0 || start + 65 > bytes.length) fail('A signature slot does not fit this witness.');
    if (bytes[start + 64] !== 0x01) fail('A signature slot is not a sighash-all placeholder.');
    for (let i = 0; i < 64; i += 1) bytes[start + i] = Number.parseInt(sig.slice(i * 2, i * 2 + 2), 16);
  }
  return bytesToHex(bytes);
}

/** The live coin at this lock: the largest UTXO whose script is the P2SH, or the largest when the list has no scripts. */
export function pickLockCoin(utxos, lockScriptHex) {
  const want = String(lockScriptHex || '').toLowerCase();
  const list = (Array.isArray(utxos) ? utxos : []).filter((row) => /^[0-9a-f]{64}$/.test(String(row?.txid || '').toLowerCase()));
  const scripted = list.filter((row) => String(row?.scriptHex || ''));
  const pool = scripted.length
    ? scripted.filter((row) => {
      const script = String(row.scriptHex).toLowerCase();
      return script === want || script.endsWith(want);
    })
    : list;
  let best = null;
  for (const row of pool) {
    let amount = 0n;
    try { amount = BigInt(row.amountSompi); } catch { continue; }
    if (amount <= 0n) continue;
    const coin = { txid: String(row.txid).toLowerCase(), index: Number(row.index) || 0, amountSompi: amount };
    if (!best || coin.amountSompi > best.amountSompi) best = coin;
  }
  return best;
}

/**
 * One input spending this P2SH coin, paying exactly the named outputs.
 * The signature script still holds placeholders. The wallet signs an empty
 * script; the sighash does not include that script.
 */
export function signingPlan({ spend, outpoint }) {
  if (!spend?.inputs?.[0] || !spend.redeemHex) fail('Name the witness before signing.');
  const redeem = hexToBytes(spend.redeemHex, 'The redeem script');
  const txid = String(outpoint?.txid || '').trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(txid)) fail('The coin transaction id must be 64 hex characters.');
  const index = Number(outpoint?.index);
  if (!Number.isInteger(index) || index < 0 || index > 0xffffffff) fail('The coin output index is not a whole number.');
  const input = {
    transactionId: txid,
    index,
    sequence: 0,
    amountSompi: spend.inputs[0].amountSompi,
    sigOpCount: redeemSigOpCount(redeem),
    prevSpkVersion: 0,
    prevSpkHex: p2shLockHex(redeem),
    signatureScriptHex: spend.signatureScriptHex,
  };
  return {
    ...spend,
    lockTime: 0,
    payloadHex: '',
    inputs: [input],
    outputs: spend.outputs.map((row) => ({ ...row, scriptVersion: 0 })),
  };
}

export function assertSiteFee(plan) {
  const input = plan?.inputs?.[0];
  if (!input) fail('Name the witness before signing.');
  const min = minStandardFeeForShape(
    [{ sigScriptLen: input.signatureScriptHex.length / 2, sigOps: input.sigOpCount }],
    plan.outputs.map((row) => row.scriptHex.length / 2),
    0,
  );
  if (plan.feeSompi < min) fail(`The network fee must be at least ${min} sompi for this transaction.`);
}

export function siteSighashHex(plan) {
  return calcTxSighashHex({
    version: 0,
    inputs: plan.inputs,
    outputs: plan.outputs,
    lockTime: plan.lockTime || 0,
    gas: 0,
    payloadHex: plan.payloadHex || '',
    inputIndex: 0,
  });
}

export function assertSiteSignature(plan, signatureHex, xonlyHex) {
  const sig = String(signatureHex || '').trim().toLowerCase().replace(/^0x/, '');
  const pub = String(xonlyHex || '').trim().toLowerCase().replace(/^0x/, '');
  if (!/^[0-9a-f]{64}$/.test(pub)) fail('Connect the schnorr key in your wallet. This page signs a slot only when that slot is that key.');
  if (!/^[0-9a-f]{128}$/.test(sig) || /^0+$/.test(sig)) fail('The wallet did not return a signature.');
  const digest = siteSighashHex(plan);
  const ok = schnorr.verify(hexToBytes(sig, 'The signature'), hexToBytes(digest, 'The sighash'), hexToBytes(pub, 'The public key'));
  if (!ok) fail('The wallet signed a different transaction. Nothing was submitted.');
}

function packedScriptPublicKey(version, scriptHex) {
  const prefix = (Number(version) || 0).toString(16).padStart(4, '0');
  return `${prefix}${String(scriptHex || '').toLowerCase()}`;
}

/** Transaction JSON for Covex Wallet. The signature script is empty so the wallet only returns a signature. */
export function siteWalletTxJson(plan) {
  return JSON.stringify({
    version: 0,
    lockTime: '0',
    gas: '0',
    subnetworkId: '00'.repeat(20),
    payload: '',
    inputs: plan.inputs.map((input) => ({
      transactionId: input.transactionId,
      index: input.index,
      previousOutpoint: { transactionId: input.transactionId, index: input.index },
      sequence: '0',
      sigOpCount: input.sigOpCount,
      signatureScript: '',
      utxo: {
        amount: input.amountSompi.toString(),
        scriptPublicKey: packedScriptPublicKey(input.prevSpkVersion, input.prevSpkHex),
      },
    })),
    outputs: plan.outputs.map((output) => ({
      value: output.valueSompi.toString(),
      scriptPublicKey: packedScriptPublicKey(output.scriptVersion, output.scriptHex),
    })),
  });
}

function bareSignature(value) {
  let hex = String(value ?? '').trim().toLowerCase().replace(/^0x/, '');
  if (hex.length === 130 && hex.endsWith('01')) hex = hex.slice(0, 128);
  if (/^[0-9a-f]{128}$/.test(hex) && !/^0+$/.test(hex)) return hex;
  return '';
}

/** The 64-byte signature Covex Wallet returned for input 0. */
export function signatureFromWallet(signed, xonlyHex) {
  let obj = signed;
  if (typeof signed === 'string') {
    try { obj = JSON.parse(signed); } catch { fail('The wallet returned a signature this page cannot read.'); }
  }
  const tx = obj?.transaction || obj?.tx || obj?.pskt || obj;
  const inputs = tx?.inputs || tx?.txInputs || obj?.inputs;
  const inp = Array.isArray(inputs) ? inputs[0] : null;
  if (!inp) fail('The wallet returned no signature.');
  const want = String(xonlyHex || '').toLowerCase();
  const partial = inp.partialSigs || inp.partial_sigs;
  if (partial && typeof partial === 'object' && !Array.isArray(partial)) {
    const hex = bareSignature(partial[want] || Object.values(partial)[0]);
    if (hex) return hex;
  }
  if (Array.isArray(partial)) {
    for (const row of partial) {
      const hex = bareSignature(row?.signature || row?.sig || row);
      if (hex) return hex;
    }
  }
  const script = String(inp.signatureScript || inp.signature_script || '').toLowerCase().replace(/^0x/, '');
  if (script.startsWith('41') && script.length >= 132) {
    const hex = bareSignature(script.slice(2, 132));
    if (hex) return hex;
  }
  fail('The wallet returned no signature.');
}

/** The transaction this page submits. Signature slots hold the wallet signature, never the placeholder. */
export function siteRestTransaction(plan, signatureHex) {
  const input = plan?.inputs?.[0];
  if (!input) fail('Name the witness before signing.');
  const script = plan.signatureSlots?.length
    ? applyWalletSignature(input.signatureScriptHex, plan.signatureSlots, signatureHex)
    : input.signatureScriptHex;
  return {
    allowOrphan: false,
    transaction: {
      version: 0,
      lockTime: 0,
      gas: 0,
      subnetworkId: '00'.repeat(20),
      payload: '',
      inputs: [{
        previousOutpoint: { transactionId: input.transactionId, index: input.index },
        signatureScript: script,
        sequence: 0,
        sigOpCount: input.sigOpCount,
      }],
      outputs: plan.outputs.map((output) => ({
        amount: output.valueSompi.toString(),
        scriptPublicKey: { version: output.scriptVersion || 0, scriptPublicKey: output.scriptHex },
      })),
    },
  };
}
