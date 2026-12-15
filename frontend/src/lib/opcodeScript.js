// Every engine-executable Kaspa opcode as a redeem-script fragment.
// A fragment is the opcode byte plus the data that push opcodes consume,
// so stacking fragments cannot swallow the next opcode as data.
// This is not a SilverScript compile. kaspaScriptArtifact records the
// bytes and the P2SH address. The page does not fund that address.
// Disabled, reserved, and always-illegal bytes are absent from this list.

import ATLAS from '../generated/covenant-atlas.json';
import { normalizeScriptHex } from './kaspaScript.js';

export function opcodeLabel(row) {
  return row?.covenant_era_overlay?.name || row?.name || '';
}

export function executableOpcodes(table = ATLAS.opcodes?.table || []) {
  return table
    .filter((row) => row.engine_executable === true)
    .map((row) => ({
      byte: row.byte,
      hex: row.hex,
      name: opcodeLabel(row),
      class: row.class,
    }));
}

export const EXECUTABLE_OPCODES = Object.freeze(executableOpcodes());

export const OPCODE_FAMILIES = Object.freeze([
  'Constants',
  'Control',
  'Stack',
  'Splice',
  'Logic',
  'Numbers',
  'Proof byte',
  'Signatures',
  'Transaction',
]);

/** Group an executable byte for the Build list. Every executable byte lands in one family. */
export function opcodeFamily(byte) {
  if (byte <= 0x60) return 'Constants';
  if (byte <= 0x6a) return 'Control';
  if (byte <= 0x7d) return 'Stack';
  if (byte <= 0x82) return 'Splice';
  if (byte <= 0x8a) return 'Logic';
  if (byte <= 0xa5) return 'Numbers';
  if (byte === 0xa6) return 'Proof byte';
  if (byte <= 0xaf) return 'Signatures';
  return 'Transaction';
}

function bytesToHex(bytes) {
  let out = '';
  for (let i = 0; i < bytes.length; i += 1) out += bytes[i].toString(16).padStart(2, '0');
  return out;
}

/** One complete instruction. Push opcodes carry an empty payload. */
export function opcodeFragment(row) {
  const byte = row.byte;
  if (row.class === 'data-push-fixed') {
    const out = new Uint8Array(byte + 1);
    out[0] = byte;
    return out;
  }
  if (byte === 0x4c) return Uint8Array.of(0x4c, 0x00);
  if (byte === 0x4d) return Uint8Array.of(0x4d, 0x00, 0x00);
  if (byte === 0x4e) return Uint8Array.of(0x4e, 0x00, 0x00, 0x00, 0x00);
  return Uint8Array.of(byte & 0xff);
}

export function fragmentHex(row) {
  return bytesToHex(opcodeFragment(row));
}

function hexScript(code) {
  const hex = normalizeScriptHex(code);
  if (!/^[0-9a-f]*$/.test(hex) || hex.length % 2 !== 0) return null;
  return hex;
}

/** The whole buffer is redeem hex, not opcode names. */
export function isRawRedeemHex(source) {
  const text = String(source ?? '').trim();
  if (!text || /[<>#]/.test(text) || text.includes('//') || /\bop_/i.test(text) || /\bOp[A-Za-z]/.test(text)) {
    return false;
  }
  const compact = text.replace(/^0x/i, '').replace(/\s+/g, '');
  return /^[0-9a-fA-F]+$/.test(compact) && compact.length % 2 === 0;
}

/**
 * Append when the editor is already redeem hex. An empty editor, a
 * SilverScript buffer, or opcode words start or continue a readable script.
 */
export function writeOpcode(code, row, lane) {
  const text = String(code || '');
  const trimmed = text.trim();
  if (lane === 'script' && trimmed && isRawRedeemHex(trimmed)) {
    return hexScript(trimmed) + fragmentHex(row);
  }
  if (lane === 'script' && trimmed) return `${text.replace(/\s+$/, '')}\n${row.name}\n`;
  return `${row.name}\n`;
}

export function assembleOpcodes(rows) {
  return rows.map((row) => fragmentHex(row)).join('');
}

/** Opcode bytes in execution order. Push payloads are skipped. Null when the script is cut off. */
export function walkOpcodes(scriptHex) {
  const hex = normalizeScriptHex(scriptHex);
  if (!hex || hex.length % 2 !== 0 || !/^[0-9a-f]+$/.test(hex)) return null;
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i += 1) bytes[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  const found = [];
  let i = 0;
  while (i < bytes.length) {
    const op = bytes[i];
    if (op >= 1 && op <= 0x4b) {
      if (i + 1 + op > bytes.length) return null;
      found.push(op);
      i += 1 + op;
      continue;
    }
    if (op === 0x4c) {
      if (i + 2 > bytes.length) return null;
      const n = bytes[i + 1];
      if (i + 2 + n > bytes.length) return null;
      found.push(op);
      i += 2 + n;
      continue;
    }
    if (op === 0x4d) {
      if (i + 3 > bytes.length) return null;
      const n = bytes[i + 1] | (bytes[i + 2] << 8);
      if (i + 3 + n > bytes.length) return null;
      found.push(op);
      i += 3 + n;
      continue;
    }
    if (op === 0x4e) {
      if (i + 5 > bytes.length) return null;
      const n = bytes[i + 1] | (bytes[i + 2] << 8) | (bytes[i + 3] << 16) | (bytes[i + 4] << 24);
      if (i + 5 + n > bytes.length) return null;
      found.push(op);
      i += 5 + n;
      continue;
    }
    found.push(op);
    i += 1;
  }
  return found;
}

const OPCODE_BY_BYTE = new Map(
  (ATLAS.opcodes?.table || []).map((row) => [row.byte, {
    byte: row.byte,
    hex: row.hex,
    name: opcodeLabel(row),
  }]),
);

/** The display name of one opcode byte, or 'byte xx' when the table has no row. */
export function opcodeNameForByte(byte) {
  return OPCODE_BY_BYTE.get(byte)?.name || `byte ${Number(byte).toString(16).padStart(2, '0')}`;
}

/** Opcode names in execution order. Null when the script is cut off. */
export function opcodesInScript(scriptHex) {
  const bytes = walkOpcodes(scriptHex);
  if (!bytes) return null;
  return bytes.map((byte) => OPCODE_BY_BYTE.get(byte) || {
    byte,
    hex: byte.toString(16).padStart(2, '0'),
    name: `byte ${byte.toString(16).padStart(2, '0')}`,
  });
}

const BY_NAME = new Map();
const REFUSED = new Map();
const MAX_REDEEM = 10_000;

function remember(key, row) {
  const name = String(key || '').trim().toLowerCase();
  if (!name) return;
  const prev = BY_NAME.get(name);
  if (prev && prev.byte !== row.byte) return;
  BY_NAME.set(name, row);
}

function formsFor(name) {
  const forms = new Set();
  const text = String(name || '').trim();
  if (!text) return forms;
  forms.add(text);
  const bare = text.replace(/^Op/i, '');
  forms.add(bare);
  forms.add(`OP_${bare}`);
  forms.add(`Op${bare}`);
  return forms;
}

function refusalFor(row) {
  const name = opcodeLabel(row);
  if (row.class === 'disabled') return `${name} is disabled on Kaspa. This editor will not write it.`;
  if (row.class === 'always-illegal') return `${name} is rejected by Kaspa.`;
  return `${name} is not an executable opcode.`;
}

for (const row of ATLAS.opcodes?.table || []) {
  if (!row.engine_executable) continue;
  const named = {
    byte: row.byte,
    hex: row.hex,
    name: opcodeLabel(row),
    class: row.class,
  };
  const names = [row.name, named.name, ...(row.also_known_as || [])];
  for (const name of names) {
    for (const form of formsFor(name)) remember(form, named);
  }
}

for (const row of ATLAS.opcodes?.table || []) {
  if (row.engine_executable) continue;
  const message = refusalFor(row);
  const names = [row.name, opcodeLabel(row), ...(row.also_known_as || [])];
  for (const name of names) {
    for (const form of formsFor(name)) {
      const key = form.toLowerCase();
      if (!BY_NAME.has(key)) REFUSED.set(key, message);
    }
  }
}

function pushBytes(data) {
  const n = data.length;
  if (n === 0) return Uint8Array.of(0x00);
  if (n <= 75) {
    const out = new Uint8Array(1 + n);
    out[0] = n;
    out.set(data, 1);
    return out;
  }
  if (n <= 0xff) {
    const out = new Uint8Array(2 + n);
    out[0] = 0x4c;
    out[1] = n;
    out.set(data, 2);
    return out;
  }
  if (n <= 0xffff) {
    const out = new Uint8Array(3 + n);
    out[0] = 0x4d;
    out[1] = n & 0xff;
    out[2] = (n >> 8) & 0xff;
    out.set(data, 3);
    return out;
  }
  const out = new Uint8Array(5 + n);
  out[0] = 0x4e;
  out[1] = n & 0xff;
  out[2] = (n >> 8) & 0xff;
  out[3] = (n >> 16) & 0xff;
  out[4] = (n >> 24) & 0xff;
  out.set(data, 5);
  return out;
}

function scriptNumberPush(token) {
  const n = BigInt(token);
  if (n === 0n) return Uint8Array.of(0x00);
  if (n === -1n) return Uint8Array.of(0x4f);
  if (n >= 1n && n <= 16n) return Uint8Array.of(0x50 + Number(n));
  const neg = n < 0n;
  let value = neg ? -n : n;
  const body = [];
  while (value > 0n) {
    body.push(Number(value & 0xffn));
    value >>= 8n;
  }
  if (body[body.length - 1] & 0x80) body.push(neg ? 0x80 : 0x00);
  else if (neg) body[body.length - 1] |= 0x80;
  return pushBytes(Uint8Array.from(body));
}

function hexPush(token) {
  const hex = token.replace(/^0x/i, '').replace(/\s+/g, '');
  if (!hex || hex.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(hex)) {
    return { error: 'A data push needs an even number of hex characters.' };
  }
  const data = new Uint8Array(hex.length / 2);
  for (let i = 0; i < data.length; i += 1) data[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return { bytes: pushBytes(data) };
}

function decodeString(body) {
  let out = '';
  for (let i = 0; i < body.length; i += 1) {
    if (body[i] !== '\\') {
      out += body[i];
      continue;
    }
    const next = body[i + 1];
    if (next === 'n') out += '\n';
    else if (next === 't') out += '\t';
    else if (next === '\\' || next === '"' || next === "'") out += next;
    else if (next === 'x' && /^[0-9a-fA-F]{2}$/.test(body.slice(i + 2, i + 4))) {
      out += String.fromCharCode(Number.parseInt(body.slice(i + 2, i + 4), 16));
      i += 2;
    } else return null;
    i += 1;
  }
  return out;
}

function concatBytes(parts) {
  const length = parts.reduce((sum, part) => sum + part.length, 0);
  const out = new Uint8Array(length);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

/**
 * Opcode words, data pushes, and small numbers become redeem bytes.
 * A buffer that is already even hex is returned unchanged.
 * This is not a SilverScript compile and it does not fund the address.
 */
export function resolveKaspaScript(source) {
  const raw = String(source ?? '').replace(/\r/g, '').trim();
  if (!raw) return { ok: false, error: 'Write an opcode or redeem hex.' };
  if (isRawRedeemHex(raw)) {
    const hex = normalizeScriptHex(raw);
    if (hex.length / 2 > MAX_REDEEM) {
      return { ok: false, error: 'The redeem script is too large to lock from this page.' };
    }
    return { ok: true, hex };
  }
  const stripped = raw
    .split('\n')
    .map((line) => {
      const mark = line.search(/\/\/|#/);
      return mark >= 0 ? line.slice(0, mark) : line;
    })
    .join('\n')
    .replace(/,/g, ' ');
  const token = /\s+|"([^"\\]|\\.)*"|'([^'\\]|\\.)*'|<[^>\n]*>|0x[0-9a-fA-F]+|-?\d+|[A-Za-z_][A-Za-z0-9_]*|./g;
  const parts = [];
  let match;
  while ((match = token.exec(stripped)) !== null) {
    const word = match[0];
    if (/^\s+$/.test(word)) continue;
    if (word.startsWith('<')) {
      const pushed = hexPush(word.slice(1, -1));
      if (pushed.error) return { ok: false, error: pushed.error };
      parts.push(pushed.bytes);
      continue;
    }
    if (word.startsWith('0x') || word.startsWith('0X')) {
      const pushed = hexPush(word);
      if (pushed.error) return { ok: false, error: pushed.error };
      parts.push(pushed.bytes);
      continue;
    }
    if (word.startsWith('"') || word.startsWith("'")) {
      const decoded = decodeString(word.slice(1, -1));
      if (decoded === null) return { ok: false, error: 'That string uses an escape this editor does not know.' };
      parts.push(pushBytes(new TextEncoder().encode(decoded)));
      continue;
    }
    if (/^-?\d+$/.test(word)) {
      parts.push(scriptNumberPush(word));
      continue;
    }
    if (/^[A-Za-z_]/.test(word)) {
      const key = word.toLowerCase();
      const row = BY_NAME.get(key);
      if (row) {
        parts.push(opcodeFragment(row));
        continue;
      }
      if (REFUSED.has(key)) return { ok: false, error: REFUSED.get(key) };
      return { ok: false, error: `No Kaspa opcode is named ${word}.` };
    }
    return { ok: false, error: `This editor cannot read “${word}” in a Kaspa script.` };
  }
  if (parts.length === 0) return { ok: false, error: 'Write an opcode or redeem hex.' };
  const bytes = concatBytes(parts);
  if (bytes.length > MAX_REDEEM) {
    return { ok: false, error: 'The redeem script is too large to lock from this page.' };
  }
  return { ok: true, hex: bytesToHex(bytes) };
}

const SCRIPT_TOKEN = /\/\/[^\n]*|#[^\n]*|"[^"\n]*"|'[^'\n]*'|<[^>\n]*>|0x[0-9a-fA-F]+|-?\d+|[A-Za-z_][\w]*/g;

/** Colour a Kaspa script without dropping a character. */
export function highlightKaspaScript(source) {
  const text = String(source || '');
  const out = [];
  let last = 0;
  let match;
  SCRIPT_TOKEN.lastIndex = 0;
  while ((match = SCRIPT_TOKEN.exec(text)) !== null) {
    if (match.index > last) out.push({ text: text.slice(last, match.index), cls: null });
    const word = match[0];
    let cls = 'sv-keyword';
    if (word.startsWith('//') || word.startsWith('#')) cls = 'sv-comment';
    else if (word.startsWith('"') || word.startsWith("'") || word.startsWith('<') || /^0x/i.test(word)) cls = 'sv-string';
    else if (/^-?\d+$/.test(word)) cls = 'sv-number';
    out.push({ text: word, cls });
    last = match.index + word.length;
  }
  if (last < text.length) out.push({ text: text.slice(last), cls: null });
  return out;
}
