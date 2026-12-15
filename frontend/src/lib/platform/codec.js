// codec.js (creator platform, owner t219u, t220u). Generic covenant byte work: hex, script
// numbers, pushes, a state decoder driven by the compiler's state layout, the CVX1 payload that
// lets anyone follow a covenant's state from chain data, and P2SH locks. Knows no event kind.
import { blake2b } from '@noble/hashes/blake2b';
import { sha256 } from '@noble/hashes/sha256';

export function hexToBytes(hex) {
  const h = String(hex || '').trim().toLowerCase().replace(/^0x/, '');
  if (h.length % 2 || /[^0-9a-f]/.test(h)) throw new Error('Not hex.');
  const out = new Uint8Array(h.length / 2);
  for (let i = 0; i < out.length; i += 1) out[i] = parseInt(h.slice(i * 2, i * 2 + 2), 16);
  return out;
}
export function bytesToHex(b) {
  return Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
}
export function concat(...parts) {
  const n = parts.reduce((s, p) => s + p.length, 0);
  const out = new Uint8Array(n);
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}
export const blake2b32 = (b) => blake2b(b, { dkLen: 32 });
export const sha256Hex = (b) => bytesToHex(sha256(b));

/** 8 byte script number as the covenant keeps it: little endian magnitude, sign in the top bit. */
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
export function readNum8(b) {
  let n = 0n;
  for (let i = 7; i >= 0; i -= 1) n = (n << 8n) | BigInt(i === 7 ? b[i] & 0x7f : b[i]);
  return (b[7] & 0x80) ? -n : n;
}

/** Canonical script push (OP_0 for empty, direct, PUSHDATA1, PUSHDATA2). */
export function push(data) {
  const n = data.length;
  if (n === 0) return Uint8Array.of(0);
  if (n <= 75) return concat(Uint8Array.of(n), data);
  if (n <= 255) return concat(Uint8Array.of(0x4c, n), data);
  if (n <= 0xffff) return concat(Uint8Array.of(0x4d, n & 0xff, n >> 8), data);
  throw new Error('A push is at most 65535 bytes.');
}

/** Reads one push at `at`. Returns { data, next }. */
export function readPush(bytes, at) {
  const op = bytes[at];
  if (op === undefined) throw new Error('State ends early.');
  if (op === 0) return { data: new Uint8Array(0), next: at + 1 };
  if (op <= 75) return { data: bytes.slice(at + 1, at + 1 + op), next: at + 1 + op };
  if (op === 0x4c) { const n = bytes[at + 1]; return { data: bytes.slice(at + 2, at + 2 + n), next: at + 2 + n }; }
  if (op === 0x4d) { const n = bytes[at + 1] | (bytes[at + 2] << 8); return { data: bytes.slice(at + 3, at + 3 + n), next: at + 3 + n }; }
  throw new Error(`Unexpected opcode ${op} in state.`);
}

/**
 * Decodes state bytes with the compiler's field list ([{ name, type: { kind, len? } }]).
 * int fields come back as strings of whole numbers (BigInt safe), bytes as hex.
 */
export function decodeState(fields, stateHex) {
  const b = hexToBytes(stateHex);
  const out = {};
  let at = 0;
  for (const f of fields || []) {
    const { data, next } = readPush(b, at);
    at = next;
    const kind = f?.type?.kind;
    if (kind === 'int') {
      if (data.length !== 8) throw new Error(`Field ${f.name} is not an 8 byte number.`);
      out[f.name] = readNum8(data).toString();
    } else if (kind === 'bool') {
      out[f.name] = data.length > 0 && data.some((x) => x !== 0) ? '1' : '0';
    } else {
      out[f.name] = bytesToHex(data);
    }
  }
  if (at !== b.length) throw new Error('The state has bytes the layout does not name.');
  return out;
}

/** Encodes a state object back to bytes with the same field list. */
export function encodeState(fields, values) {
  return concat(...(fields || []).map((f) => {
    const kind = f?.type?.kind;
    const v = values[f.name];
    if (kind === 'int') return concat(Uint8Array.of(8), num8(v ?? 0));
    if (kind === 'bool') return push(String(v) === '1' || v === true ? Uint8Array.of(1) : new Uint8Array(0));
    const data = hexToBytes(v || '');
    if (f.type?.len && data.length !== f.type.len) throw new Error(`Field ${f.name} must be ${f.type.len} bytes.`);
    return push(data);
  }));
}

export function p2shSpkHex(redeem) {
  return `aa20${bytesToHex(blake2b32(redeem))}87`;
}
export function p2pkSpkHex(xonlyHex) {
  return `20${String(xonlyHex).toLowerCase()}ac`;
}

/** The redeem of a coin of `compiled` (server compile facts) holding `stateHex`. */
export function redeemFor(compiled, stateHex) {
  const state = hexToBytes(stateHex);
  if (!compiled?.state_len || state.length !== Number(compiled.state_len)) throw new Error('The state is not the length this contract keeps.');
  return concat(hexToBytes(compiled.code_prefix_hex), state, hexToBytes(compiled.code_suffix_hex || ''));
}

/** CVX1: "CVX1" | u8 count | per entry u16 output, u16 contract index, u16 length, state. */
export function encodeCvx1(entries) {
  if (!Array.isArray(entries) || entries.length > 255) throw new Error('CVX1 holds 0 to 255 entries.');
  const parts = [new TextEncoder().encode('CVX1'), Uint8Array.of(entries.length)];
  for (const { output, contract, stateHex } of entries) {
    const s = hexToBytes(stateHex);
    const h = new Uint8Array(6);
    const dv = new DataView(h.buffer);
    dv.setUint16(0, output, true); dv.setUint16(2, contract, true); dv.setUint16(4, s.length, true);
    parts.push(h, s);
  }
  return bytesToHex(concat(...parts));
}
export function decodeCvx1(payloadHex) {
  const p = hexToBytes(payloadHex || '');
  if (p.length < 5 || new TextDecoder().decode(p.slice(0, 4)) !== 'CVX1') return null;
  const n = p[4];
  const dv = new DataView(p.buffer, p.byteOffset, p.byteLength);
  const out = [];
  let at = 5;
  for (let i = 0; i < n; i += 1) {
    if (at + 6 > p.length) return null;
    const output = dv.getUint16(at, true); const contract = dv.getUint16(at + 2, true); const len = dv.getUint16(at + 4, true);
    at += 6;
    if (at + len > p.length) return null;
    out.push({ output, contract, stateHex: bytesToHex(p.slice(at, at + len)) });
    at += len;
  }
  return out;
}

/** Verifies CVX1 entries against a transaction's outputs: each must lock to its claimed redeem. */
export function verifyCvx1(entries, outputsSpkHex, compiledByIndex) {
  return entries.map((e) => {
    const c = compiledByIndex[e.contract];
    try {
      const spk = p2shSpkHex(redeemFor(c, e.stateHex));
      return { ...e, ok: spk === String(outputsSpkHex[e.output] || '').toLowerCase() };
    } catch {
      return { ...e, ok: false };
    }
  });
}
