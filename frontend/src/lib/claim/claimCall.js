// claimCall.js (grokbot3 CC-14, owner 2026-11-26). Build a version 1 call of one entry of a
// claimed covenant, as an unsigned plan in the same shape the backend prepare routes return,
// so the existing wallet adapter (v1PlanSigning) and the engine gate (POST /covenant/broadcast
// with check_only) handle it. Pure: no I/O, no keys, no signing. The covenant checks every rule;
// the engine replays the signed transaction before anything is sent.
import { ADDRESS_VERSION, decodeKaspaAddress } from '../multiparty/kaspaAddress.js';
import { bytesToHex, hexToBytes, scriptHashOf } from './claimModel.js';
import { genesisCovenantId, genesisPayloadHex } from '../gamePlay.js';

const HEX32 = /^[0-9a-f]{64}$/;
export const SCRIPT_UNITS_PER_SIGOP = 100000n;
export const SCRIPT_UNITS_PER_BUDGET_UNIT = 10000n;
export const FREE_SCRIPT_UNITS_PER_INPUT = 9999n;

/** Script push of `data` (OP_0 for empty, direct, PUSHDATA1, PUSHDATA2). */
export function pushBytes(data) {
  const n = data.length;
  let head;
  if (n <= 75) head = [n];
  else if (n <= 255) head = [0x4c, n];
  else if (n <= 0xffff) head = [0x4d, n & 0xff, n >> 8];
  else throw new Error('A push is at most 65535 bytes.');
  const out = new Uint8Array(head.length + n);
  out.set(head, 0); out.set(data, head.length);
  return out;
}

/** 8 byte script number: little endian magnitude, sign in the top bit (the covenant's int form). */
export function scriptNum8(v) {
  let n = BigInt(v);
  const neg = n < 0n; if (neg) n = -n;
  if (n > 0x7fffffffffffffffn) throw new Error('A whole number is out of range.');
  const b = new Uint8Array(8);
  for (let i = 0; i < 8; i += 1) { b[i] = Number(n & 0xffn); n >>= 8n; }
  if (neg) b[7] |= 0x80;
  return b;
}

function concat(parts) {
  const len = parts.reduce((s, p) => s + p.length, 0);
  const out = new Uint8Array(len); let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

export const argKind = (p) => String((p?.type && typeof p.type === 'object' ? p.type.kind : p?.type) || '');

/** Script public key hex (no version) for a wallet or covenant address. */
export function scriptOfAddress(address) {
  const d = decodeKaspaAddress(String(address || '').trim().toLowerCase());
  const h = bytesToHex(d.payload);
  if (d.version === ADDRESS_VERSION.PUBKEY) return `20${h}ac`;
  if (d.version === ADDRESS_VERSION.PUBKEY_ECDSA) return `21${h}ab`;
  if (d.version === ADDRESS_VERSION.SCRIPT_HASH) return `aa20${h}87`;
  throw new Error('That address type is not supported.');
}

/**
 * Witness of one entry: each parameter in declared order, then the 4 byte dispatch tag.
 * A sig parameter is an empty 65 byte slot (0x41 then 65 zero bytes) the wallet fills.
 * `label(name)` gives the plain words for messages.
 */
export function encodeWitness(entry, values, label = (n) => n) {
  const tag = hexToBytes(entry?.dispatch_tag || '');
  if (!tag || tag.length !== 4) throw new Error('This entry has no dispatch tag in the compiled script.');
  const params = entry.params || entry.args || [];
  const parts = []; const slots = []; let at = 0;
  const add = (b) => { parts.push(b); at += b.length; };
  for (const p of params) {
    const kind = argKind(p); const name = p.name; const raw = values?.[name];
    const v = typeof raw === 'string' ? raw.trim() : raw;
    if (kind === 'sig') {
      add(Uint8Array.of(0x41));
      slots.push({ param: name, kind: 'schnorr_sighash_all', witness_offset: at });
      add(new Uint8Array(65));
    } else if (kind === 'int') {
      if (!/^-?\d+$/.test(String(v ?? ''))) throw new Error(`${label(name)} must be a whole number.`);
      add(Uint8Array.of(0x08)); add(scriptNum8(v));
    } else if (kind === 'bool') {
      // silverc pushes a bool argument as a script number: OP_1 for true, OP_0 for false.
      const t = String(v ?? '').toLowerCase();
      if (!['true', 'false', '1', '0', 'yes', 'no'].includes(t)) throw new Error(`${label(name)} needs Yes or No.`);
      add(Uint8Array.of(['true', '1', 'yes'].includes(t) ? 0x51 : 0x00));
    } else if (kind === 'pubkey') {
      let h = String(v || '').toLowerCase();
      if (/^kaspa:/.test(h)) { const d = decodeKaspaAddress(h); if (d.version !== ADDRESS_VERSION.PUBKEY) throw new Error(`${label(name)} must be a kaspa:q wallet address or a 32 byte key.`); h = bytesToHex(d.payload); }
      if (!HEX32.test(h)) throw new Error(`${label(name)} must be a kaspa:q wallet address or a 32 byte key in hex.`);
      add(pushBytes(hexToBytes(h)));
    } else if (kind === 'byte') {
      // One byte argument: silverc checks the item size is 1. It goes in an explicit
      // OP_DATA_1 push, the same form silverc uses for byte constants. OP_0 would push an
      // empty item and fail that check. Kaspa stopped requiring minimal pushes when
      // covenants activated (rusty-kaspa #913, live with Toccata), so 01 05 and OP_5 both
      // pass the kaspa-txscript 2.1.0 engine.
      const b = hexToBytes(String(v || '').toLowerCase().replace(/^0x/, ''));
      if (!b || b.length !== 1) throw new Error(`${label(name)} must be 1 byte of hex.`);
      add(Uint8Array.of(0x01, b[0]));
    } else if (/^(bytes|datasig|fixed_bytes)$|^byte\[\d*\]$/.test(kind)) {
      const b = hexToBytes(String(v || ''));
      if (!b) throw new Error(`${label(name)} must be hex.`);
      const typeLen = p?.type && typeof p.type === 'object' && kind === 'fixed_bytes' && Number.isInteger(p.type.len) ? p.type.len : 0;
      const want = Number((kind.match(/byte\[(\d+)\]/) || [])[1] || typeLen || 0);
      if (want && b.length !== want) throw new Error(`${label(name)} must be ${want} ${want === 1 ? 'byte' : 'bytes'} of hex.`);
      add(pushBytes(b));
    } else if (kind === 'string') {
      // A string is its UTF-8 bytes in one push (silverscript measures its length in bytes).
      add(pushBytes(new TextEncoder().encode(String(raw ?? ''))));
    } else if (kind === 'dynamic_array' || /^int\[\]$/.test(kind)) {
      // int[] is ONE push of whole 8 byte script numbers, one per element (silverscript-lang
      // rejects a payload that is not a whole number of elements).
      const item = p?.type && typeof p.type === 'object' ? argKind({ type: p.type.item }) : 'int';
      if (item && item !== 'int') throw new Error(`${label(name)} is a list of ${item}. This page can send lists of whole numbers only.`);
      const text = String(v ?? '').trim();
      const nums = text === '' ? [] : text.split(/[\s,;]+/).filter(Boolean);
      if (nums.some((x) => !/^-?\d+$/.test(x))) throw new Error(`${label(name)} must be whole numbers separated by commas.`);
      add(pushBytes(concat(nums.map((x) => scriptNum8(x)))));
    } else {
      throw new Error(`${label(name)} is a kind of value (${kind || 'unknown'}) this page cannot encode yet.`);
    }
  }
  add(pushBytes(tag));
  return { witness: concat(parts), slots };
}

function parseOps(script) {
  const ops = []; let i = 0;
  while (i < script.length) {
    const op = script[i]; i += 1; let n = 0;
    if (op >= 0x01 && op <= 0x4b) n = op;
    else if (op === 0x4c) { n = script[i]; i += 1; }
    else if (op === 0x4d) { n = script[i] | (script[i + 1] << 8); i += 2; }
    else if (op === 0x4e) { n = (script[i] | (script[i + 1] << 8) | (script[i + 2] << 16)) + script[i + 3] * 0x1000000; i += 4; }
    if (n === undefined || Number.isNaN(n) || i + n > script.length) return null;
    ops.push([op, script.subarray(i, i + n)]); i += n;
  }
  return ops;
}

function smallInt(d) {
  if (!d.length || d.length > 2) return null;
  let v = 0; d.forEach((b, k) => { v |= b << (8 * k); });
  const sign = 0x80 << (8 * (d.length - 1));
  if (v & sign) return null;
  return v >= 1 && v <= 20 ? BigInt(v) : null;
}

/** Upper bound of signature checks in a script (post Toccata counting, as the backend counts). */
export function sigopsUpperBound(script) {
  const ops = parseOps(script); if (!ops) return null;
  let s = 0n; let prev = null;
  for (const [op, data] of ops) {
    const count = prev; prev = null;
    if ([0xab, 0xac, 0xad, 0xd7, 0xd8].includes(op)) s += 1n;
    else if ([0xa9, 0xae, 0xaf].includes(op)) s += count ?? 20n;
    else if (op >= 0x51 && op <= 0x60) prev = BigInt(op - 0x50);
    else if (op <= 0x4e) prev = smallInt(data);
  }
  return s;
}

/** Compute budget of a P2SH input spent with `sigScript` (its last push is the redeem). */
export function computeBudgetP2sh(sigScript) {
  const ops = parseOps(sigScript); if (!ops || !ops.length) throw new Error('The signature script could not be read.');
  const redeem = ops[ops.length - 1][1];
  const sigops = sigopsUpperBound(redeem); if (sigops == null) throw new Error('The script could not be read.');
  const units = sigops * SCRIPT_UNITS_PER_SIGOP + BigInt(sigScript.length + 35) * 100n;
  const over = units > FREE_SCRIPT_UNITS_PER_INPUT ? units - FREE_SCRIPT_UNITS_PER_INPUT : 0n;
  const b = (over + SCRIPT_UNITS_PER_BUDGET_UNIT - 1n) / SCRIPT_UNITS_PER_BUDGET_UNIT;
  if (b > 65535n) throw new Error('This call needs more compute than one input may carry.');
  return Number(b);
}

/**
 * State bytes for new values: each field in order, ints as 8 byte script numbers, bool as one
 * byte (0 or 1) in an explicit push, byte fields as raw pushes. `fields` [{name, type}], `values` by name.
 */
export function encodeState(fields, values, label = (n) => n) {
  const parts = [];
  for (const f of fields) {
    const v = String(values?.[f.name] ?? '').trim();
    if (f.type === 'int') { if (!/^-?\d+$/.test(v)) throw new Error(`${label(f.name)} must be a whole number.`); parts.push(Uint8Array.of(0x08), scriptNum8(v)); }
    else if (f.type === 'bool') {
      // State bools are one byte, 0 or 1, in an explicit push (silverscript abi encode_state_payload).
      const t = v.toLowerCase();
      if (!['true', 'false', '1', '0', 'yes', 'no'].includes(t)) throw new Error(`${label(f.name)} needs Yes or No.`);
      parts.push(Uint8Array.of(0x01, ['true', '1', 'yes'].includes(t) ? 1 : 0));
    }
    else {
      const ft = String(f.type);
      const b = hexToBytes(v); const want = Number((ft.match(/byte\[(\d+)\]/) || ft.match(/^fixed_bytes\((\d+)\)$/) || [])[1] || (ft === 'pubkey' ? 32 : ft === 'byte' ? 1 : 0));
      if (!b || (want && b.length !== want)) throw new Error(`${label(f.name)} must be ${want || 'some'} ${want === 1 ? 'byte' : 'bytes'} of hex.`);
      parts.push(pushBytes(b));
    }
  }
  return concat(parts);
}

/** The redeem with its state span replaced by new state bytes. */
export function redeemWithState(redeemHex, span, stateBytes) {
  const r = hexToBytes(redeemHex); const off = Number(span?.offset); const len = Number(span?.len);
  if (!r || !Number.isInteger(off) || !Number.isInteger(len) || off + len > r.length) throw new Error('The state of this script could not be located.');
  return bytesToHex(concat([r.subarray(0, off), stateBytes, r.subarray(off + len)]));
}

/**
 * The unsigned version 1 plan for one call.
 * coin: { tx_id, index, value_sompi }; outputs: [{ address, sompi } | { redeemHex, sompi, keep: true }
 *   | { redeemHex, sompi, spawn: true, group }]
 *
 * CC-47 (owner t31u): a spawn output starts a NEW covenant in the same call (KIP-20 genesis
 * authorized by input 0, the called coin). Its covenant id is the genesis id of that outpoint over
 * every spawn output of the same group (index, value, script), exactly as a wallet genesis
 * (genesisPlan.js) computes it. With one spawned script the payload carries it (aa20 hash, redeem),
 * so anyone can read the new coin's script from the chain. The called covenant's own code still
 * decides whether it allows the extra output; the engine replays the signed call before anything is sent.
 */
export function buildCallPlan({ entry, redeemHex, coin, values, outputs, covenantId, sequence = 0, lockTime = 0, label }) {
  if (!coin || !HEX32.test(String(coin.tx_id || ''))) throw new Error('This covenant has no coin to spend right now.');
  if (!Array.isArray(outputs) || !outputs.length) throw new Error('Add at least one output.');
  const { witness, slots } = encodeWitness(entry, values, label);
  const redeem = hexToBytes(redeemHex);
  const sigScript = concat([witness, pushBytes(redeem)]);
  const spawnGroups = new Map();
  outputs.forEach((o, i) => {
    if (!o?.spawn) return;
    if (o.keep) throw new Error(`Output ${i + 1} cannot both stay in this covenant and start a new one.`);
    const r = String(o.redeemHex || '').toLowerCase();
    if (!r || r.length % 2 || !/^[0-9a-f]+$/.test(r)) throw new Error(`Output ${i + 1} needs the compiled script of the covenant it starts.`);
    const g = String(o.group ?? 'a');
    if (!spawnGroups.has(g)) spawnGroups.set(g, []);
    spawnGroups.get(g).push([i, BigInt(o.sompi).toString(), `aa20${scriptHashOf(r)}87`]);
  });
  const spawnIds = new Map();
  for (const [g, list] of spawnGroups) spawnIds.set(g, genesisCovenantId(String(coin.tx_id).toLowerCase(), Number(coin.index || 0), list));
  if ([...spawnIds.values()].some((id) => id === String(covenantId || '').toLowerCase())) throw new Error('A new covenant cannot reuse the id of the covenant that starts it.');
  const outs = outputs.map((o, i) => {
    const sompi = BigInt(o.sompi);
    if (sompi <= 0n) throw new Error(`Output ${i + 1} needs an amount above zero.`);
    if (o.spawn) {
      const r = String(o.redeemHex).toLowerCase();
      return { value_sompi: sompi.toString(), script_public_key_hex: `aa20${scriptHashOf(r)}87`, redeem_hex: r, spawn: true, covenant: { authorizing_input: 0, covenant_id: spawnIds.get(String(o.group ?? 'a')) } };
    }
    if (o.keep) {
      if (!HEX32.test(String(covenantId || ''))) throw new Error('This coin carries no covenant id, so it cannot continue as the same covenant.');
      return { value_sompi: sompi.toString(), script_public_key_hex: `aa20${scriptHashOf(o.redeemHex)}87`, redeem_hex: o.redeemHex, covenant: { authorizing_input: 0, covenant_id: covenantId } };
    }
    return { value_sompi: sompi.toString(), script_public_key_hex: scriptOfAddress(o.address) };
  });
  const spawned = outs.map((o, i) => (o.spawn ? { output_index: i, covenant_id: o.covenant.covenant_id, redeem_hex: o.redeem_hex, script_hash: o.script_public_key_hex.slice(4, 68), value_sompi: o.value_sompi } : null)).filter(Boolean);
  const spawnScripts = [...new Set(spawned.map((x) => x.redeem_hex))];
  const spawnPayload = spawnScripts.length === 1 ? genesisPayloadHex(spawnScripts[0]) : '';
  return {
    success: true, signed: false, submit: false, broadcast: false,
    entry: entry.name, tx_version: 1, lock_time: Number(lockTime) || 0,
    inputs: [{
      previous_outpoint: { transaction_id: String(coin.tx_id).toLowerCase(), index: Number(coin.index || 0) },
      value_sompi: Number(coin.value_sompi),
      redeem_hex: String(redeemHex).toLowerCase(),
      witness_hex: bytesToHex(witness),
      signature_script_hex: bytesToHex(sigScript),
      sequence: Number(sequence) || 0,
      sig_slots: slots,
      compute_budget: computeBudgetP2sh(sigScript),
    }],
    outputs: outs,
    funding_input_compute_budget: 11,
    ...(spawnPayload ? { payload_hex: spawnPayload } : {}),
    ...(spawned.length ? { spawned } : {}),
  };
}

// Relay fee of the Kaspa node (Toccata mempool): 100 sompi per gram of fee mass, where fee mass is
// the larger of compute mass and normalized transient mass (2 grams per serialized byte). Compute
// mass is size + 10 per script public key byte (with its 2 byte version) + 100 grams per compute
// budget unit (rusty-kaspa GRAMS_PER_COMPUTE_BUDGET_UNIT). Checked against mainnet: the version 1
// genesis of the tic_match claim (34a58282..., one budget 11 input, 5409 byte payload) has mass
// 7592, exactly this formula, and the node's own refusals quote compute masses this formula gives
// for version 0. A fee that is still too low is refused by the node at Send and nothing moves.
export const RELAY_SOMPI_PER_GRAM = 100n;
export const GRAMS_PER_BUDGET_UNIT = 100n;
export const P2PK_SIG_SCRIPT_BYTES = 66;
export const P2PK_SCRIPT_BYTES = 34;

/** Fee mass of a version 1 plan plus `walletInputs` pay to key inputs and `changeOutputs` change outputs. */
export function callFeeMass(plan, { walletInputs = 0, changeOutputs = 0, walletBudget } = {}) {
  const ins = Array.isArray(plan?.inputs) ? plan.inputs : [];
  const outs = Array.isArray(plan?.outputs) ? plan.outputs : [];
  const fBudget = BigInt(walletBudget ?? plan?.funding_input_compute_budget ?? 11);
  const payload = BigInt(String(plan?.payload_hex || '').length / 2);
  // transaction_estimated_serialized_size: version, input count, output count, lock time,
  // subnetwork, gas, payload hash, payload length and payload.
  let size = 2n + 8n + 8n + 8n + 20n + 8n + 32n + 8n + payload;
  let spkMass = 0n; let budget = 0n;
  const input = (sigLen, b) => { size += 32n + 4n + 8n + BigInt(sigLen) + 8n + 2n; budget += BigInt(b); };
  const output = (spkLen, covenant) => { size += 8n + 2n + 8n + BigInt(spkLen) + (covenant ? 34n : 0n); spkMass += (2n + BigInt(spkLen)) * 10n; };
  for (const i of ins) input(String(i.signature_script_hex || '').length / 2, Number(i.compute_budget || 0));
  for (let k = 0; k < walletInputs; k += 1) input(P2PK_SIG_SCRIPT_BYTES, fBudget);
  for (const o of outs) output(String(o.script_public_key_hex || '').length / 2, !!o.covenant);
  for (let k = 0; k < changeOutputs; k += 1) output(P2PK_SCRIPT_BYTES, false);
  const compute = size + spkMass + budget * GRAMS_PER_BUDGET_UNIT;
  const transient = 2n * size;
  return { size, compute, transient, mass: compute > transient ? compute : transient };
}

/**
 * The network fee for one call: the node's relay minimum for this exact shape with a 10 percent
 * margin, rounded up to 1000 sompi. Never below 0.001 KAS.
 */
export function tightCallFee(plan, opts = {}) {
  const { mass } = callFeeMass(plan, opts);
  const need = mass * RELAY_SOMPI_PER_GRAM;
  const withMargin = need + (need * 10n + 99n) / 100n;
  const rounded = ((withMargin + 999n) / 1000n) * 1000n;
  return rounded < 100000n ? 100000n : rounded;
}
