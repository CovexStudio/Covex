// Public v1 scenario. The previous transaction is always synthetic. This
// module never asks a wallet to sign or uses a live outpoint.
import { sha256 } from '@noble/hashes/sha256';
import { hexToBytes as bytes, bytesToHex as hex } from '@noble/hashes/utils';
import { previewSignPskt } from '../../wallet/ext/signPskt.js';
import { requestJson } from '../submitCovenantSpend.js';
import { p2shLock, witness, push } from './covenantKit.js';
import { testArgValue, reasonText } from './testBench.js';

const context = 'covenant-v1-transition';
const max = 2100000000000000000n;

export function whole(value, name, limit = 18446744073709551615n) {
  if ((typeof value === 'number' && !Number.isSafeInteger(value)) ||
      !['number', 'bigint', 'string'].includes(typeof value) || !/^[0-9]{1,20}$/.test(String(value)) || BigInt(value) > limit) {
    throw new Error(name + ' needs an exact unsigned integer up to ' + limit + '.');
  }
  return String(BigInt(value));
}

function script(value, name, maxBytes, optional = false) {
  if (typeof value !== 'string' || (!optional && !value) || value.length > maxBytes * 2 ||
      value.length % 2 || /[^0-9a-f]/i.test(value)) throw new Error('Check ' + name + ' hex and the limit of ' + maxBytes + ' bytes.');
  return value.toLowerCase();
}

function suffix(redeem) {
  const b = bytes(redeem);
  if (b.length === 1 && b[0] >= 1 && b[0] <= 16) return (0x50 + b[0]).toString(16);
  if (redeem === '81') return '4f';
  return hex(push(b));
}

// Independent encoding for response correlation with Rust replay_blob_v2.
// The returned digest covers all outputs in order, witness, payload and budget.
export function transitionWire(req) {
  if (req?.context !== context || !Number.isInteger(req.budget) ||
      !Array.isArray(req.outputs) || !req.outputs.length ||
      req.outputs.some(o => typeof o?.bound !== 'boolean')) {
    throw new Error('Provide the complete v1 test context, compute budget and output bindings.');
  }
  const raw = [];
  function put(n, width) {
    let v = BigInt(n);
    if (v < 0n || v >= 1n << BigInt(width * 8)) throw new Error('Value outside the v1 replay range.');
    for (let i = 0; i < width; i++) { raw.push(Number(v & 255n)); v >>= 8n; }
  }
  function block(h) {
    const data = bytes(h);
    put(data.length, 4);
    raw.push(...data);
  }
  put(1, 2); put(req.lock, 8); block(req.payload);
  put(1, 2); put(0, 32); put(0, 4);
  put(req.sequence, 8); put(0, 1); put(1, 1); put(req.budget, 2);
  block(req.witness + suffix(req.redeem));
  put(req.amount, 8); put(0, 2); block(p2shLock(req.redeem));
  put(req.daa, 8); put(0, 1); put(1, 1);
  raw.push(...bytes(req.covenant));
  put(req.outputs.length, 2);
  for (const o of req.outputs) {
    put(o.value, 8); put(0, 2); block(o.output);
    put(o.bound ? 1 : 0, 1);
    if (o.bound) { put(0, 2); raw.push(...bytes(req.covenant)); }
  }
  put(0, 2);
  return Uint8Array.from(raw);
}

function sampleDigest(req) {
  const tx = {
    version: 1, lockTime: req.lock, subnetworkId: '00'.repeat(20), payload: req.payload, gas: '0',
    inputs: [{
      transactionId: '00'.repeat(32), index: 0, sequence: req.sequence, sigOpCount: 0,
      computeBudget: req.budget, signatureScript: '',
      utxo: { address: null, amount: req.amount, scriptPublicKey: '0000' + p2shLock(req.redeem),
        blockDaaScore: req.daa, isCoinbase: false, covenantId: req.covenant },
    }],
    outputs: req.outputs.map(o => ({
      value: o.value, scriptPublicKey: '0000' + o.output,
      ...(o.bound ? { covenant: { authorizingInput: 0, covenantId: req.covenant } } : {}),
    })),
  };
  const options = { signInputs: [{ index: 0, p2sh: true, sighashType: 1 }] };
  return previewSignPskt({ txJsonString: JSON.stringify(tx), options }).digests[0].sighashHex;
}

export function prepareTransition({ contract, entry, args = {}, coin, outputs, lockTime = '0',
  sequence = '0', payload = '', budget = '10' }) {
  const fn = contract?.entries?.[entry];
  if (!fn?.params) throw new Error('Choose a compiled entry to test.');
  if (!Array.isArray(outputs) || !outputs.length || outputs.length > 8) throw new Error('Choose one to eight outputs to test.');
  const id = coin?.covenant_id;
  if (typeof id !== 'string' || !/^[0-9a-f]{64}$/i.test(id)) throw new Error('This test needs a 32-byte covenant ID.');
  // Invented sample coins can start at score one. Never fill a gap in
  // an observed previous output with a synthetic score.
  if (coin.observed === true && coin.daa_score == null) {
    throw new Error('The previous output is missing its DAA score. Refresh the coin before testing.');
  }
  const amount = whole(coin.value_sompi, 'Coin amount', max);
  let fee = BigInt(amount);
  const req = {
    context, covenant: id.toLowerCase(), amount, lock: whole(lockTime, 'Lock time'), sequence: whole(sequence, 'Sequence'),
    budget: Number(whole(budget, 'Compute budget', 500n)), payload: script(payload.trim(), 'payload', 2048, true),
    daa: whole(coin.daa_score ?? '1', 'Test DAA score'), redeem: script(coin.redeem_hex, 'redeem script', 10000),
    outputs: outputs.map((o, i) => {
      const bound = o.covenant != null;
      if (bound && (o.covenant.authorizing_input !== 0 || o.covenant.covenant_id?.toLowerCase() !== id.toLowerCase() || o.covenant.genesis)) {
        throw new Error('Each successor must continue the selected input.');
      }
      const value = whole(o.value_sompi, 'Output ' + (i + 1), max);
      if (value === '0') throw new Error('Each output needs a positive amount.');
      fee -= BigInt(value);
      return { value, output: script(o.script_public_key_hex, 'output ' + (i + 1), 1000), bound };
    }),
  };
  if (fee < 0n) throw new Error('Outputs exceed this input. The test does not add wallet coins.');
  const values = Object.create(null);
  let digest = '';
  for (const p of fn.params) {
    const raw = Object.hasOwn(args, p.name) ? args[p.name] : undefined;
    if (p.type.kind === 'sig' && raw) {
      if (!String(raw).startsWith('key:')) throw new Error('Use a named test identity instead of a wallet signature.');
      digest ||= sampleDigest(req);
    }
    const value = testArgValue(p.type, raw, digest);
    if (value !== undefined) values[p.name] = value;
  }
  req.witness = script(witness(contract, entry, values).hex, 'test witness', 12000, true);
  return { req, fee, trace: hex(sha256(transitionWire(req))), scriptBytes: (req.witness.length + suffix(req.redeem).length) / 2 };
}

export async function replayTransition(plan, options = {}) {
  const { req, fee, trace, scriptBytes } = prepareTransition(plan);
  const { ok, body } = await requestJson('/script/scenario', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(req),
    cache: 'no-store', credentials: 'omit',
  }, options);
  if (!ok) throw new Error(body?.error || 'The reference engine did not finish. Retry this test.');
  if (body?.context !== context || body.broadcast !== false || body.trace !== trace ||
      !['accepted', 'rejected'].includes(body.result) || body.fee !== String(fee) ||
      ![body.fee_floor, body.storage_mass, body.compute_mass, body.normalized_transient_mass].every(v => typeof v === 'string' && /^(?:0|[1-9]\d{0,19})$/.test(v)) ||
      (body.result === 'accepted' ? body.reason !== null : !/^[A-Za-z]+$/.test(body.reason || ''))) {
    throw new Error('The engine reply did not match this test. Refresh and retry.');
  }
  const accepted = body.result === 'accepted';
  return { accepted, trace, scriptBytes, fee, outputs: req.outputs, reason: body.reason,
    text: accepted ? 'The witness satisfies the script for this sample.' : reasonText(body.reason),
    compute: body.compute_mass, storage: body.storage_mass, transient: body.normalized_transient_mass,
    feeFloor: BigInt(body.fee_floor), relay: body.relay_issue };
}
