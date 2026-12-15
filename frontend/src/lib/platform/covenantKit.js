// covenantKit.js (grokbot3 CS-30, owner t246u). The byte work every creator site and test needs,
// driven only by the compiler's own description of a contract: its entries (dispatch tag and typed
// parameters) and its state fields. Knows no event and no kind. The same rules are mirrored in
// public/site-sdk/v1.js (Covex.kit) so a site can use them without a bundler; a test keeps the two
// byte for byte equal.
//
// Encoding facts, checked against silverc 1548bbdd and the toccata engine on 2026-12-08:
//   state int        08 + 8 byte little endian magnitude with the sign in the top bit
//   state bool       01 01 for true, 01 00 for false
//   state byte       01 + the byte
//   bytes, byte[N], pubkey, string   one canonical push
//   fixed arrays     one push of the items side by side (int items are 8 bytes each)
//   witness int      the shortest script number push (8 byte form is also accepted)
//   witness bool     01 01 for true, OP_0 for false
//   witness sig      41 + 65 bytes (64 byte Schnorr signature plus the sighash type)
//   every entry      its arguments in order, then a push of its 4 byte dispatch tag
import { hexToBytes, bytesToHex, concat, blake2b32 } from './codec.js';

export { hexToBytes, bytesToHex };

const low = (v) => String(v ?? '').trim().toLowerCase().replace(/^0x/, '');

/** 8 byte sign and magnitude number. */
export function num8(v) {
  let n = BigInt(v);
  const neg = n < 0n;
  if (neg) n = -n;
  if (n >= 1n << 63n) throw new Error('Number out of range.');
  const out = new Uint8Array(8);
  for (let i = 0; i < 8; i += 1) { out[i] = Number(n & 0xffn); n >>= 8n; }
  if (neg) out[7] |= 0x80;
  return out;
}

/** Shortest script number (empty for zero). */
export function scriptNum(v) {
  let n = BigInt(v);
  if (n === 0n) return new Uint8Array(0);
  const neg = n < 0n;
  if (neg) n = -n;
  const out = [];
  while (n > 0n) { out.push(Number(n & 0xffn)); n >>= 8n; }
  if (out[out.length - 1] & 0x80) out.push(neg ? 0x80 : 0);
  else if (neg) out[out.length - 1] |= 0x80;
  if (out.length > 8) throw new Error('Number out of range.');
  return Uint8Array.from(out);
}

/** Reads a little endian sign and magnitude number of any length up to 8 bytes. */
export function readNum(b) {
  if (!b.length) return 0;
  let n = 0n;
  for (let i = b.length - 1; i >= 0; i -= 1) n = (n << 8n) | BigInt(i === b.length - 1 ? b[i] & 0x7f : b[i]);
  if (b[b.length - 1] & 0x80) n = -n;
  return n >= BigInt(Number.MIN_SAFE_INTEGER) && n <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(n) : n.toString();
}

/** Canonical data push. */
export function push(data) {
  const n = data.length;
  if (n === 0) return Uint8Array.of(0);
  if (n < 0x4c) return concat(Uint8Array.of(n), data);
  if (n <= 0xff) return concat(Uint8Array.of(0x4c, n), data);
  if (n <= 0xffff) return concat(Uint8Array.of(0x4d, n & 0xff, n >> 8), data);
  return concat(Uint8Array.of(0x4e, n & 0xff, (n >> 8) & 0xff, (n >> 16) & 0xff, n >>> 24), data);
}

/** Splits a push only script into its items: { at, op, data } with data null for a non push op. */
export function readPushes(hexOrBytes) {
  const b = typeof hexOrBytes === 'string' ? hexToBytes(hexOrBytes) : hexOrBytes;
  const out = [];
  let i = 0;
  while (i < b.length) {
    const op = b[i];
    const at = i;
    let len = -1;
    let skip = 1;
    if (op === 0) len = 0;
    else if (op < 0x4c) len = op;
    else if (op === 0x4c) { len = b[i + 1]; skip = 2; }
    else if (op === 0x4d) { len = b[i + 1] | (b[i + 2] << 8); skip = 3; }
    else if (op === 0x4e) { len = (b[i + 1] | (b[i + 2] << 8) | (b[i + 3] << 16)) + b[i + 4] * 0x1000000; skip = 5; }
    else if (op === 0x4f) { out.push({ at, op, data: Uint8Array.of(0x81) }); i += 1; continue; }
    else if (op >= 0x51 && op <= 0x60) { out.push({ at, op, data: Uint8Array.of(op - 0x50) }); i += 1; continue; }
    if (len < 0) { out.push({ at, op, data: null }); i += 1; continue; }
    if (i + skip + len > b.length) throw new Error('A push runs past the end of the script.');
    out.push({ at, op, data: b.slice(i + skip, i + skip + len) });
    i += skip + len;
  }
  return out;
}

/** A type from the compiler ({ kind, len, item }) or a source spelling ('int', 'byte[32]', 'int[3]'). */
export function typeOf(t) {
  if (t && typeof t === 'object') {
    const kind = String(t.kind || '');
    if (kind === 'fixed_array' || kind === 'array') return { kind, len: t.len ?? null, item: typeOf(t.item) };
    return { kind, len: t.len ?? null };
  }
  const s = String(t || '').replace(/\s+/g, '');
  let m = s.match(/^(.*)\[(\d*)\]$/);
  if (m && m[1] !== 'byte') return { kind: m[2] ? 'fixed_array' : 'array', len: m[2] ? Number(m[2]) : null, item: typeOf(m[1]) };
  if (s === 'byte[]' || s === 'bytes') return { kind: 'bytes', len: null };
  m = s.match(/^byte\[(\d+)\]$/);
  if (m) return { kind: 'fixed_bytes', len: Number(m[1]) };
  return { kind: s, len: null };
}

/** A short plain name for a type, for forms and errors. */
export function typeText(t) {
  const x = typeOf(t);
  if (x.kind === 'fixed_bytes') return `byte[${x.len}]`;
  if (x.kind === 'fixed_array') return `${typeText(x.item)}[${x.len}]`;
  if (x.kind === 'array') return `${typeText(x.item)}[]`;
  if (x.kind === 'bytes') return 'byte[]';
  return x.kind;
}

function itemBytes(item, v, name) {
  if (item.kind === 'int') return num8(toInt(v, name));
  if (item.kind === 'bool') return Uint8Array.of(toBool(v) ? 1 : 0);
  if (item.kind === 'byte') return Uint8Array.of(toByte(v, name));
  const b = toBytes(v, name);
  const want = item.kind === 'pubkey' ? 32 : item.len;
  if (want && b.length !== want) throw new Error(`${name} items are ${want} bytes each.`);
  return b;
}
function itemSize(item) {
  if (item.kind === 'int') return 8;
  if (item.kind === 'bool' || item.kind === 'byte') return 1;
  if (item.kind === 'pubkey') return 32;
  return item.len || 0;
}

function toInt(v, name) {
  if (typeof v === 'bigint') return v;
  if (typeof v === 'number' && Number.isInteger(v)) return BigInt(v);
  const s = String(v ?? '').trim().replace(/_/g, '');
  if (!/^-?[0-9]{1,19}$/.test(s)) throw new Error(`${name} is a whole number.`);
  return BigInt(s);
}
function toBool(v) {
  return v === true || v === 1 || /^(true|1|yes)$/i.test(String(v ?? '').trim());
}
function toByte(v, name) {
  const n = Number(v);
  if (!Number.isInteger(n) || n < 0 || n > 255) throw new Error(`${name} is a byte from 0 to 255.`);
  return n;
}
function toBytes(v, name) {
  if (v instanceof Uint8Array) return v;
  if (Array.isArray(v)) return Uint8Array.from(v);
  const h = low(v);
  if (h.length % 2 || /[^0-9a-f]/.test(h)) throw new Error(`${name} is hex bytes.`);
  return hexToBytes(h);
}

/** The bytes of one value without its push, for a state field or an argument. */
export function valueBytes(t, v, name = 'value') {
  const x = typeOf(t);
  switch (x.kind) {
    case 'int': return null;
    case 'bool': return null;
    case 'byte': return Uint8Array.of(toByte(v, name));
    case 'string': return new TextEncoder().encode(String(v ?? ''));
    case 'fixed_array':
    case 'array': {
      const list = Array.isArray(v) ? v : String(v ?? '').split(',').map((s) => s.trim()).filter((s) => s !== '');
      if (x.kind === 'fixed_array' && list.length !== x.len) throw new Error(`${name} has exactly ${x.len} items.`);
      return concat(...list.map((it, i) => itemBytes(x.item, it, `${name}[${i}]`)));
    }
    default: {
      const b = toBytes(v, name);
      const want = x.kind === 'pubkey' ? 32 : x.kind === 'datasig' ? 64 : x.kind === 'fixed_bytes' ? x.len : null;
      if (want !== null && b.length !== want) throw new Error(`${name} is ${want} bytes (${want * 2} hex characters).`);
      return b;
    }
  }
}

/** One state field as the redeem keeps it. */
export function encodeField(t, v, name = 'field') {
  const x = typeOf(t);
  if (x.kind === 'int') return concat(Uint8Array.of(8), num8(toInt(v, name)));
  if (x.kind === 'bool') return Uint8Array.of(1, toBool(v) ? 1 : 0);
  return push(valueBytes(x, v, name));
}

/** One entry argument as the witness carries it. A sig without a value is an empty 65 byte slot. */
export function encodeArg(t, v, name = 'argument') {
  const x = typeOf(t);
  if (x.kind === 'int') return push(scriptNum(toInt(v, name)));
  if (x.kind === 'bool') return toBool(v) ? Uint8Array.of(1, 1) : Uint8Array.of(0);
  if (x.kind === 'sig') {
    const b = v === undefined || v === null || v === '' ? new Uint8Array(65) : toBytes(v, name);
    if (b.length !== 65) throw new Error(`${name} is a 65 byte signature (64 bytes and the sighash type).`);
    return concat(Uint8Array.of(0x41), b);
  }
  return push(valueBytes(x, v, name));
}

function decodeItem(item, b) {
  if (item.kind === 'int') return readNum(b);
  if (item.kind === 'bool') return b.length > 0 && b.some((x) => x !== 0);
  if (item.kind === 'byte') return b[0] ?? 0;
  return bytesToHex(b);
}

/** A pushed value back to JavaScript: numbers for int, true or false, text, hex for bytes. */
export function decodeValue(t, data) {
  const x = typeOf(t);
  if (x.kind === 'int') return readNum(data);
  if (x.kind === 'bool') return data.length > 0 && data.some((b) => b !== 0);
  if (x.kind === 'byte') return data[0] ?? 0;
  if (x.kind === 'string') return new TextDecoder().decode(data);
  if (x.kind === 'fixed_array' || x.kind === 'array') {
    const size = itemSize(x.item);
    if (!size) return bytesToHex(data);
    const out = [];
    for (let i = 0; i + size <= data.length; i += size) out.push(decodeItem(x.item, data.slice(i, i + size)));
    return out;
  }
  return bytesToHex(data);
}

/**
 * One contract from any of the shapes Covex hands out: a stored project's compiled[name]
 * (dispatch_tag, params, state_fields, state_offset, state_len), POST /compile's
 * abi.contracts[name], or a whole POST /compile body (its script_hex is kept).
 */
export function contractOf(src, name) {
  if (!src || typeof src !== 'object') throw new Error('No compiled contract was given.');
  let c = src;
  let scriptHex = '';
  if (src.abi?.contracts) {
    const n = name || src.contract_name || Object.keys(src.abi.contracts)[0];
    c = src.abi.contracts[n];
    if (!c) throw new Error(`The compile has no contract named ${n}.`);
    c = { ...c, contract_name: n };
    scriptHex = low(src.script_hex || '');
  }
  const entriesIn = c.entries || {};
  const entries = {};
  for (const [en, e] of Object.entries(entriesIn)) {
    entries[en] = { name: en, tag: low(e.dispatch_tag || e.tag || ''), params: (e.params || e.args || []).map((p) => ({ name: p.name, type: typeOf(p.type) })) };
  }
  const fieldsIn = c.state_fields || c.runtime_state?.fields || c.fields || [];
  const span = c.compiled?.state_span || { offset: c.state_offset, len: c.state_len };
  return {
    name: c.contract_name || c.name || name || '',
    entries,
    fields: fieldsIn.map((f) => ({ name: f.name, type: typeOf(f.type) })),
    stateOffset: Number(span?.offset ?? 0),
    stateLen: Number(span?.len ?? 0),
    scriptHex,
  };
}

export function encodeState(contract, values) {
  const v = values || {};
  return bytesToHex(concat(...contract.fields.map((f) => {
    if (!(f.name in v)) throw new Error(`State field ${f.name} has no value.`);
    return encodeField(f.type, v[f.name], f.name);
  })));
}

/** Reads the state fields starting at byte `at` of `bytes`. Returns { state, end }. */
function readState(contract, bytes, at) {
  const state = {};
  let o = at;
  for (const f of contract.fields) {
    if (f.type.kind === 'int') {
      if (bytes[o] !== 8) throw new Error(`State field ${f.name} is not an 8 byte number.`);
      state[f.name] = readNum(bytes.slice(o + 1, o + 9));
      o += 9;
      continue;
    }
    const [item] = readPushes(bytes.slice(o, Math.min(bytes.length, o + 5 + 65536))).slice(0, 1);
    if (!item || item.data === null) throw new Error(`State field ${f.name} is not a push.`);
    state[f.name] = decodeValue(f.type, item.data);
    const head = item.op === 0x4c ? 2 : item.op === 0x4d ? 3 : item.op === 0x4e ? 5 : 1;
    o += (item.op >= 0x51 || item.op === 0x4f) ? 1 : head + item.data.length;
  }
  return { state, end: o };
}

/** State values from a state hex (the state part only). */
export function decodeState(contract, stateHex) {
  const b = hexToBytes(stateHex);
  const { state, end } = readState(contract, b, 0);
  if (end !== b.length) throw new Error('The state has bytes left over.');
  return state;
}

/** State values from a whole redeem script. */
export function stateOfRedeem(contract, redeemHex) {
  return readState(contract, hexToBytes(redeemHex), contract.stateOffset).state;
}

/** The redeem script of the same contract holding new state values. Fields not given keep theirs. */
export function redeemWithState(contract, redeemHex, values) {
  const b = hexToBytes(redeemHex);
  const { state, end } = readState(contract, b, contract.stateOffset);
  const next = encodeState(contract, { ...state, ...(values || {}) });
  return bytesToHex(b.slice(0, contract.stateOffset)) + next + bytesToHex(b.slice(end));
}

/** The P2SH lock (script public key hex) of a redeem. */
export function p2shLock(redeemHex) {
  return `aa20${bytesToHex(blake2b32(hexToBytes(redeemHex)))}87`;
}
export function p2pkLock(xonlyHex) {
  const k = low(xonlyHex);
  if (!/^[0-9a-f]{64}$/.test(k)) throw new Error('A key is 32 bytes of hex.');
  return `20${k}ac`;
}

/**
 * The witness of one entry: its arguments then its dispatch tag. Returns
 * { hex, sigSlots: [{ param, offset }] } where offset is the first byte of each 65 byte signature.
 */
export function witness(contract, entry, args = {}) {
  const e = contract.entries[entry];
  if (!e) throw new Error(`${contract.name || 'This contract'} has no entry named ${entry}.`);
  const parts = [];
  const sigSlots = [];
  let len = 0;
  for (const p of e.params) {
    const v = args[p.name];
    if (v === undefined && p.type.kind !== 'sig') throw new Error(`${entry} needs ${p.name} (${typeText(p.type)}).`);
    const bytes = encodeArg(p.type, v, p.name);
    if (p.type.kind === 'sig') sigSlots.push({ param: p.name, offset: len + 1, filled: !(v === undefined || v === null || v === '') });
    parts.push(bytes);
    len += bytes.length;
  }
  if (e.tag) parts.push(push(hexToBytes(e.tag)));
  return { hex: bytesToHex(concat(...parts)), sigSlots };
}

/** The whole signature script of a P2SH spend: the witness then a push of the redeem. */
export function signatureScript(contract, entry, args, redeemHex) {
  const w = witness(contract, entry, args);
  return { hex: w.hex + bytesToHex(push(hexToBytes(redeemHex))), sigSlots: w.sigSlots };
}

/** Writes a 65 byte signature into a slot of a witness or signature script. */
export function fillSig(hex, offset, sig65Hex) {
  const b = hexToBytes(hex);
  const s = hexToBytes(sig65Hex);
  if (s.length !== 65) throw new Error('A signature is 65 bytes.');
  b.set(s, offset);
  return bytesToHex(b);
}

/** Which entry a signature script (or bare witness) called, with its decoded arguments. */
export function readCall(contract, scriptHex) {
  const items = readPushes(scriptHex);
  if (items.some((x) => x.data === null)) throw new Error('This script is not push only.');
  const datas = items.map((x) => x.data);
  for (const e of Object.values(contract.entries)) {
    for (const withRedeem of [true, false]) {
      const n = e.params.length + (e.tag ? 1 : 0) + (withRedeem ? 1 : 0);
      if (datas.length !== n) continue;
      const tagAt = e.params.length;
      if (e.tag && bytesToHex(datas[tagAt]) !== e.tag) continue;
      const args = {};
      e.params.forEach((p, i) => { args[p.name] = p.type.kind === 'sig' ? bytesToHex(datas[i]) : decodeValue(p.type, datas[i]); });
      return { entry: e.name, args, redeemHex: withRedeem ? bytesToHex(datas[n - 1]) : '' };
    }
  }
  return null;
}

/**
 * A plan input (the shape Covex.tx.sign takes) that spends `coin` through `entry`.
 * coin: { txid | tx_id, index, value | amount, redeem_hex, covenant_id, daa_score }.
 */
export function planInput(contract, coin, entry, args = {}, { budget = 10, signer = '', sequence = 0 } = {}) {
  const redeem = low(coin.redeem_hex || coin.redeemHex || '');
  if (!redeem) throw new Error('The coin has no redeem script. Read it with Covex.chain.coin first.');
  const txid = low(coin.txid || coin.tx_id || coin.transaction_id || '');
  if (!/^[0-9a-f]{64}$/.test(txid)) throw new Error('The coin has no transaction id.');
  const s = signatureScript(contract, entry, args, redeem);
  return {
    previous_outpoint: { transaction_id: txid, index: Number(coin.index || 0) },
    redeem_hex: redeem,
    signature_script_hex: s.hex,
    value_sompi: String(coin.value_sompi ?? coin.value ?? coin.amount ?? 0),
    compute_budget: Number(budget),
    sequence: Number(sequence),
    daa_score: String(coin.daa_score ?? coin.daa ?? 0),
    covenant_id: coin.covenant_id ? low(coin.covenant_id) : null,
    sig_slots: s.sigSlots.filter((x) => !x.filled).map((x) => ({ param: x.param, witness_offset: x.offset, ...(signer ? { signer: low(signer) } : {}) })),
  };
}

/** A plan output that keeps a covenant going (`covenantId` bound to plan input `input`) or pays a lock. */
export function planOutput(lockOrRedeem, sompi, { redeem = false, covenantId = '', input = 0 } = {}) {
  const spk = redeem ? p2shLock(lockOrRedeem) : low(lockOrRedeem);
  return {
    script_public_key_hex: spk,
    value_sompi: String(sompi),
    ...(redeem ? { redeem_hex: low(lockOrRedeem) } : {}),
    ...(covenantId ? { covenant: { authorizing_input: Number(input), covenant_id: low(covenantId) } } : {}),
  };
}
