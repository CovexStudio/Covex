// v1PlanSigning.js - turn a backend version 1 covenant plan into a Covex Wallet signing request,
// and put the wallet's signatures back into the plan's witness slots.
//
// The backend prepare routes (POST /events/templates/{kind}/prepare-create|prepare-join|
// prepare-move, POST /chess/table/{hash}/prepare-join|prepare-move) return an UNSIGNED plan:
// tx_version 1, inputs with the covenant redeem, a witness with empty 65 byte signature slots
// (sig_slots[].witness_offset), and outputs with their KIP-20 covenant binding. This module is
// pure bookkeeping between that plan and the wallet:
//
//   walletRequestFromPlan(plan, opts) -> { txJsonString, options }   (the signPskt request)
//   broadcastBodyFromSigned(plan, signed, opts) -> POST /covenant/broadcast body
//
// It never signs, never holds a key and never sends. Every field it cannot prove is refused.
// The wallet recomputes the version 1 sighash itself from txJsonString, and the backend's
// engine gate replays the finished transaction before anything reaches the node, so a wrong
// adapter fails closed in two places.

import { markP2shInputs } from '../p2shSignInputs.js';
import { expectedP2shScriptHex, hexToBytes, bytesToHex } from './covenantRedeemer.js';
import { assertStorageMass } from '../storageMass.js';

const NATIVE_SUBNETWORK = '00'.repeat(20);
const HEX = /^(?:[0-9a-f]{2})*$/;
const HEX32 = /^[0-9a-f]{64}$/;

function hexOf(value, what) {
  const h = String(value ?? '').trim().toLowerCase();
  if (!h || !HEX.test(h)) throw new Error(`${what} must be non-empty even-length hex.`);
  return h;
}

function u64(value, what) {
  if (typeof value === 'number' && !Number.isSafeInteger(value)) throw new Error(`${what} is not a safe integer.`);
  const s = String(value ?? '').trim();
  if (!/^[0-9]+$/.test(s)) throw new Error(`${what} must be a non-negative integer.`);
  const n = BigInt(s);
  if (n > 0xffffffffffffffffn) throw new Error(`${what} is outside u64.`);
  return n.toString();
}

function restU64(value, name) {
  const exact = u64(value, name);
  return BigInt(exact) > BigInt(Number.MAX_SAFE_INTEGER) ? exact : Number(exact);
}

function requireIndexed(input) {
  const score = input?.block_daa_score ?? input?.blockDaaScore ?? input?.utxo?.blockDaaScore;
  if (input?.pending || input?.utxo?.pending || input?.reorged || input?.is_accepted === false ||
      input?.unspent === false || String(score) === '18446744073709551615') {
    throw new Error('Wait for the node to index the version 1 input and its covenant binding. A pending or spent output cannot be used for replay.');
  }
}

function budgetOf(value, what) {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0 || n > 0xffff) throw new Error(`${what} must be an integer from 0 to 65535.`);
  return n;
}

function bindingOf(raw, inputCount, what) {
  if (raw === undefined || raw === null) return null;
  const authorizingInput = Number(raw.authorizing_input ?? raw.authorizingInput);
  const covenantId = String(raw.covenant_id ?? raw.covenantId ?? '').trim().toLowerCase();
  if (!Number.isInteger(authorizingInput) || authorizingInput < 0 || authorizingInput >= inputCount) {
    throw new Error(`${what} authorizing input is outside the transaction inputs.`);
  }
  if (!HEX32.test(covenantId)) throw new Error(`${what} covenant id must be 32 bytes of hex.`);
  return { authorizingInput, covenantId };
}

function checkPlan(plan) {
  if (!plan || typeof plan !== 'object') throw new Error('The plan is empty.');
  if (Number(plan.tx_version) !== 1) throw new Error('This adapter handles version 1 covenant plans only.');
  if (plan.signed === true || plan.broadcast === true) throw new Error('The plan says it is already signed or broadcast.');
  if (!Array.isArray(plan.inputs) || plan.inputs.length === 0) throw new Error('The plan has no inputs.');
  if (!Array.isArray(plan.outputs) || plan.outputs.length === 0) throw new Error('The plan has no outputs.');
}

/**
 * @param {object} plan  - the backend's unsigned version 1 plan
 * @param {object} opts
 * @param {number} [opts.computeBudget]     - per covenant input, when the plan does not carry one
 * @param {string} [opts.coinCovenantId]    - covenant id of the coin being spent (KIP-20), if known
 * @param {string|number} [opts.coinDaaScore] - DAA score of that coin, if known (not hashed)
 * @param {Array}  [opts.extraInputs]       - wallet funding inputs, already in safe JSON input shape
 * @param {Array} [opts.extraOutputs] - e.g. change: { value, scriptPublicKey: '0000<script>' }
 * @param {number[]} [opts.signExtra]       - indexes into extraInputs this wallet also signs
 * @param {string} [opts.game]              - plain name for the review screen
 */
export function walletRequestFromPlan(plan, opts = {}) {
  checkPlan(plan);
  const extraInputs = Array.isArray(opts.extraInputs) ? opts.extraInputs : [];
  const inputCount = plan.inputs.length + extraInputs.length;
  requireIndexed({pending: opts.coinPending, blockDaaScore: opts.coinDaaScore});
  plan.inputs.forEach(requireIndexed);
  extraInputs.forEach(requireIndexed);
  const coinCovenantId = opts.coinCovenantId ? String(opts.coinCovenantId).trim().toLowerCase() : null;
  if (coinCovenantId && !HEX32.test(coinCovenantId)) throw new Error('coinCovenantId must be 32 bytes of hex.');

  const covIdOf = (v, i) => { const c = String(v).trim().toLowerCase(); if (!HEX32.test(c)) throw new Error(`Plan input ${i} covenant id is not 32 bytes of hex.`); return c; };
  const inputs = plan.inputs.map((inp, i) => {
    const outpoint = inp.previous_outpoint || {};
    const txid = String(outpoint.transaction_id ?? '').trim().toLowerCase();
    if (!HEX32.test(txid)) throw new Error(`Plan input ${i} outpoint is not a 32 byte txid.`);
    const redeem = hexOf(inp.redeem_hex, `Plan input ${i} redeem`);
    const script = hexOf(inp.signature_script_hex, `Plan input ${i} signature script`);
    const budgetRaw = inp.compute_budget ?? opts.computeBudget;
    if (budgetRaw === undefined || budgetRaw === null) {
      throw new Error(`Plan input ${i} has no compute budget. A version 1 covenant input needs one.`);
    }
    return {
      transactionId: txid,
      index: Number(outpoint.index ?? 0),
      sequence: u64(inp.sequence ?? 0, 'Input sequence'),
      sigOpCount: 0,
      computeBudget: budgetOf(budgetRaw, `Plan input ${i} compute budget`),
      signatureScript: script,
      utxo: {
        address: null,
        amount: u64(inp.value_sompi, `Plan input ${i} value`),
        scriptPublicKey: `0000${expectedP2shScriptHex(hexToBytes(redeem))}`,
        blockDaaScore: u64(opts.coinDaaScore ?? 0, 'coinDaaScore'),
        isCoinbase: false,
        // v8: an input may carry its own covenant id (the event listing coin in a close or a
        // 100 percent withdraw); otherwise the spent game coin's id applies.
        covenantId: inp.covenant_id ? covIdOf(inp.covenant_id, i) : coinCovenantId,
      },
    };
  });

  const unique = new Set();
  for (const input of [...inputs,...extraInputs]) {
    const txid = String(input.transactionId || '').toLowerCase();
    const at = Number(input.index);
    if (!HEX32.test(txid) || !/^\d+$/.test(String(input.index)) || !Number.isInteger(at) || at > 0xffffffff) {
      throw new Error('Invalid version 1 input outpoint.');
    }
    const key = txid + ':' + at;
    if (unique.has(key)) throw new Error('A version 1 transaction cannot spend the same coin twice.');
    unique.add(key);
  }

  const outputs = plan.outputs.map((o, n) => {
    const script = hexOf(o.script_public_key_hex, `Plan output ${n} script`);
    if (o.redeem_hex) {
      const expect = expectedP2shScriptHex(hexToBytes(hexOf(o.redeem_hex, `Plan output ${n} redeem`)));
      if (expect !== script) throw new Error(`Plan output ${n} does not lock to the redeem it names.`);
    }
    const binding = bindingOf(o.covenant, inputCount, `Plan output ${n}`);
    return {
      value: u64(o.value_sompi, `Plan output ${n} value`),
      scriptPublicKey: `0000${script}`,
      ...(binding ? { covenant: binding } : {}),
    };
  });
  for (const extra of Array.isArray(opts.extraOutputs) ? opts.extraOutputs : []) outputs.push(extra);

  const signInputs = [];
  plan.inputs.forEach((inp, i) => {
    if (Array.isArray(inp.sig_slots) && inp.sig_slots.length) signInputs.push({ index: i, sighashType: 1 });
  });
  for (const k of Array.isArray(opts.signExtra) ? opts.signExtra : []) {
    signInputs.push({ index: plan.inputs.length + Number(k), sighashType: 1 });
  }
  if (!signInputs.length) throw new Error('The plan has nothing for this wallet to sign.');

  const bound = outputs.find((o) => o.covenant);
  // opts.feeBps names the fee of THIS step (0 for a step that pays the covenant nothing, such as a check in).
  const feeBps = opts.feeBps ?? plan.fee_bps ?? plan.current_state?.fee_bps ?? plan.successor?.state?.fee_bps ?? null;
  const tx = {
    version: 1,
    inputs: [...inputs, ...extraInputs],
    outputs,
    subnetworkId: NATIVE_SUBNETWORK,
    lockTime: u64(plan.lock_time ?? 0, 'Lock time'),
    gas: '0',
    // The step payload ("cvx" 01 index successor state) lets chain discovery follow the coin.
    payload: /^([0-9a-f]{2})*$/i.test(String(plan?.payload_hex || '')) ? String(plan?.payload_hex || '').toLowerCase() : '',
  };
  // KIP-9: a transaction with a too small output is refused by the node after signing; refuse it
  // here instead, before the wallet is asked to sign anything.
  if (opts.massCheck !== false) assertStorageMass(tx, { what: opts.massWhat || 'This step', hint: opts.massHint || '' });
  return {
    txJsonString: JSON.stringify(tx),
    options: {
      // Audit W-05: the covenant coins (script hash locks) are marked p2sh; funding coins stay plain.
      signInputs: markP2shInputs(tx, signInputs),
      covexReview: {
        entry: String(plan.entry || ''),
        game: String(opts.game || plan.kind || ''),
        ...(feeBps === null || feeBps === undefined ? {} : { feeBps: Number(feeBps) }),
        ...(bound ? { covenantId: bound.covenant.covenantId } : coinCovenantId ? { covenantId: coinCovenantId } : {}),
      },
    },
  };
}

function signaturesFrom(signed) {
  if (Array.isArray(signed?.signatures)) return signed.signatures;
  const wire = typeof signed === 'string' ? JSON.parse(signed) : (signed?.signedJson ? JSON.parse(signed.signedJson) : signed);
  const tx = wire?.transaction || wire?.tx || wire;
  const out = [];
  (tx?.inputs || []).forEach((inp, index) => {
    const sigs = inp && inp.partialSigs ? Object.values(inp.partialSigs) : [];
    if (sigs.length === 1) out.push({ index, signatureHex: String(sigs[0]) });
  });
  return out;
}

/**
 * Fill the plan's empty signature slots with the wallet's signatures and return the body for
 * POST /covenant/broadcast. Pass check_only to ask the server's engine without sending.
 *
 * @param {object} plan
 * @param {object|string} signed - signPskt result ({ signatures } or the signed JSON with partialSigs)
 * @param {object} opts
 * @param {string} opts.walletXonlyHex   - the wallet key; a slot naming another signer is refused
 * @param {string} opts.txJsonString     - the exact request the wallet signed (for budgets and extra inputs)
 * @param {boolean} [opts.checkOnly]
 */
export function broadcastBodyFromSigned(plan, signed, opts = {}) {
  checkPlan(plan);
  const me = String(opts.walletXonlyHex || '').trim().toLowerCase();
  if (!HEX32.test(me)) throw new Error('walletXonlyHex must be the 32 byte x only key that signed.');
  const request = JSON.parse(String(opts.txJsonString || ''));
  const sigs = new Map(signaturesFrom(signed).map((s) => [Number(s.index), String(s.signatureHex).toLowerCase()]));

  const inputs = request.inputs.map((inp, i) => {
    let script;
    const sig = sigs.get(i);
    if (i < plan.inputs.length) {
      const p = plan.inputs[i];
      const bytes = hexToBytes(hexOf(p.signature_script_hex, `Plan input ${i} signature script`));
      for (const slot of Array.isArray(p.sig_slots) ? p.sig_slots : []) {
        if (slot.signer && String(slot.signer).toLowerCase() !== me) {
          throw new Error(`Plan input ${i} slot ${slot.param} is for another key, not this wallet.`);
        }
        if (!sig || !/^[0-9a-f]{128}$/.test(sig)) throw new Error(`Input ${i} has no 64 byte wallet signature.`);
        const at = Number(slot.witness_offset);
        if (!Number.isInteger(at) || at < 1 || at + 65 > bytes.length || bytes[at - 1] !== 0x41) {
          throw new Error(`Plan input ${i} slot ${slot.param} is not a 65 byte signature push.`);
        }
        if (bytes.slice(at, at + 65).some((b) => b !== 0)) throw new Error(`Plan input ${i} slot ${slot.param} is not empty.`);
        bytes.set(hexToBytes(sig), at);
        bytes[at + 64] = 0x01; // SIGHASH_ALL
      }
      script = bytesToHex(bytes);
    } else {
      // A wallet funding input (pay to its own key): the signature script is one push of sig||01.
      script = sig ? `41${sig}01` : String(inp.signatureScript || '');
      if (!script) throw new Error(`Funding input ${i} is not signed.`);
    }
    return {
      previousOutpoint: { transactionId: inp.transactionId, index: Number(inp.index) },
      signatureScript: script,
      sequence: restU64(inp.sequence ?? 0, 'Input sequence'),
      sigOpCount: Number(inp.sigOpCount ?? 0),
      ...(inp.computeBudget !== undefined && inp.computeBudget !== null ? { computeBudget: Number(inp.computeBudget) } : {}),
    };
  });
  const outputs = request.outputs.map((o) => {
    const spk = String(o.scriptPublicKey);
    return {
      amount: String(o.value),
      scriptPublicKey: { version: parseInt(spk.slice(0, 4), 16), scriptPublicKey: spk.slice(4) },
      ...(o.covenant ? { covenant: { authorizingInput: o.covenant.authorizingInput, covenantId: o.covenant.covenantId } } : {}),
    };
  });
  return {
    network: 'mainnet',
    ...(opts.checkOnly ? { check_only: true } : {}),
    transaction: {
      version: 1,
      inputs,
      outputs,
      lockTime: restU64(request.lockTime ?? 0, 'Lock time'),
      subnetworkId: NATIVE_SUBNETWORK,
      payload: String(request.payload || ''),
    },
  };
}
