import { assertOpcodeOperation, opcodeReadiness } from './opcodePolicy.js';
// Every engine-executable Kaspa opcode as a redeem-script fragment.
// A fragment is the opcode byte plus the data that push opcodes consume,
// so stacking fragments cannot swallow the next opcode as data.
// This is not a SilverScript compile. kaspaScriptArtifact records the
// bytes and the P2SH address. The page does not fund that address.
// Disabled, reserved, and always-illegal bytes are absent from this list.

import { encodeDataPush } from './rawInstruction.js';
import ATLAS from '../generated/covenant-atlas.json';
import { normalizeScriptHex, walkOpcodes, scriptDefect, EDITOR_REDEEM_LIMIT } from './kaspaScript.js';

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
  if (!opcodeReadiness(row?.byte,'author').allowed) return text;
  const trimmed = text.trim();
  if (lane === 'script' && trimmed && isRawRedeemHex(trimmed)) {
    return hexScript(trimmed) + fragmentHex(row);
  }
  if (lane === 'script' && trimmed) return `${text.replace(/\s+$/, '')}\n${row.name}\n`;
  return `${row.name}\n`;
}

export function assembleOpcodes(rows) {
  const hex = rows.map((row) => fragmentHex(row)).join('');
  if (hex) assertOpcodeOperation(hex,{network:'mainnet',operation:'assemble'});
  return hex;
}

export { walkOpcodes };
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
  // Byte escapes represent a single stack byte, including 80..ff.
  // Encode ordinary Unicode segments as UTF-8 exactly once.
  const encoder = new TextEncoder();
  const parts = [];
  let start = 0;
  for (let i = 0; i < body.length; i += 1) {
    if (body[i] !== '\\') continue;
    if (i > start) parts.push(encoder.encode(body.slice(start, i)));
    const next = body[++i];
    if (next === 'n') parts.push(Uint8Array.of(10));
    else if (next === 't') parts.push(Uint8Array.of(9));
    else if (next === '\\' || next === '"' || next === "'") parts.push(encoder.encode(next));
    else if (next === 'x' && /^[0-9a-fA-F]{2}$/.test(body.slice(i + 1, i + 3))) {
      parts.push(Uint8Array.of(Number.parseInt(body.slice(i + 1, i + 3), 16)));
      i += 2;
    } else return null;
    start = i + 1;
  }
  parts.push(encoder.encode(body.slice(start)));
  return concatBytes(parts);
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
// Read-only decoding is also used to reopen old archives. Re-applying
// policy here would make a previously named instruction impossible to export.
export function decodeKaspaScript(source) {
  const raw = String(source ?? '').replace(/\r\n?/g, '\n');
  if (!raw.trim()) return { ok: false, error: 'Write an opcode or redeem hex.' };
  if (isRawRedeemHex(raw)) {
    const hex = normalizeScriptHex(raw);
    // Keep an incomplete push editable. Artifact construction checks it again.
    return {ok:true,hex};
  }
  // Recognize comments and separators outside strings. Removing them before
  // tokenizing would alter literal bytes and therefore the resulting lock.
  const token = /[\s,]+|\/\/[^\n]*|#[^\n]*|"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|<[^>\n]*>|0[xX][0-9a-fA-F]+|-?\d+|[A-Za-z_][A-Za-z0-9_]*(?::[a-fA-F0-9]+)?|./g;
  const parts = [];
  let size = 0;
  let match;
  const fail = message => {
    const prefix = raw.slice(0, match.index);
    return { ok: false, error: 'Line ' + prefix.split('\n').length + ', column ' +
      (match.index - prefix.lastIndexOf('\n')) + '. ' + message };
  };
  while ((match = token.exec(raw)) !== null) {
    const word = match[0];
    if (/^[\s,#]/.test(word) || word.startsWith('//')) continue;
    if (word.length > EDITOR_REDEEM_LIMIT * 4 + 2) return fail('This value is too large. Shorten the data push.');
    if (word === '"' || word === "'") return fail('Unclosed string. End it with a matching quote on this line.');
    if (word.startsWith('<')) {
      const pushed = hexPush(word.slice(1, -1));
      if (pushed.error) return fail(pushed.error);
      parts.push(pushed.bytes);
    } else if (word.startsWith('0x') || word.startsWith('0X')) {
      const pushed = hexPush(word);
      if (pushed.error) return fail(pushed.error);
      parts.push(pushed.bytes);
    } else if (word.startsWith('"') || word.startsWith("'")) {
      const decoded = decodeString(word.slice(1, -1));
      if (decoded === null) return fail('Unknown string escape. Use a two-digit hex byte or escape the quote.');
      parts.push(pushBytes(decoded));
    } else if (/^-?\d+$/.test(word)) {
      const digits = word.replace(/^-?0*/, '');
      if (digits.length > 19 || (digits.length === 19 && digits > '9223372036854775807')) {
        return fail('A script number must fit in eight signed-magnitude bytes. Use angle brackets to push raw hex.');
      }
      parts.push(scriptNumberPush(word));
    } else if (/^[A-Za-z_]/.test(word)) {
      const [key,payload] = word.toLowerCase().split(':');
      const row = BY_NAME.get(key);
      if (!row) return fail(REFUSED.get(key) || ('No Kaspa opcode is named ' + word + '. Check the spelling in Opcodes.'));
      if (payload === undefined) parts.push(opcodeFragment(row));
      else {
        const push = encodeDataPush(row.byte,payload);
        if (push.error) return fail(push.error);
        parts.push(push.bytes);
      }
    } else {
      return fail('Unexpected character “' + word + '”. Use opcode names or enclose hex bytes in angle brackets.');
    }
    size += parts.at(-1).length;
    if (size > EDITOR_REDEEM_LIMIT) return fail('This editor accepts at most 10,000 redeem bytes. Shorten the script or reduce pushed data.');
  }
  if (parts.length === 0) return { ok: false, error: 'Write an opcode or redeem hex.' };
  return { ok: true, hex: bytesToHex(concatBytes(parts)) };
}

const SCRIPT_TOKEN = /:[a-fA-F0-9]+|\/\/[^\n]*|#[^\n]*|"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|<[^>\n]*>|0[xX][0-9a-fA-F]+|-?\d+|[A-Za-z_][\w]*/g;

export function resolveKaspaScript(source) {
  const decoded = decodeKaspaScript(source);
  if (!decoded.ok) return decoded;
  const error = scriptDefect(decoded.hex, { editing: true });
  return error ? {ok:false,error} : decoded;
}

/** Colour a Kaspa script without dropping a character. */
export function highlightKaspaScript(source, { families = false } = {}) {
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
    else if (word.startsWith('"') || word.startsWith("'") || word.startsWith('<') || word.startsWith(':') || /^0x/i.test(word)) cls = 'sv-string';
    else if (/^-?\d+$/.test(word)) cls = 'sv-number';
    else if (families) {
      const row = BY_NAME.get(word.toLowerCase());
      if (!row) cls = 'sv-variable';
      else {
        const family = opcodeFamily(row.byte);
        if (family === 'Constants') cls = 'sv-constant';
        else if (family === 'Signatures' || family === 'Transaction') cls = 'sv-builtin';
        else if (family === 'Numbers' || family === 'Logic') cls = 'sv-function';
      }
    }
    out.push({ text: word, cls });
    last = match.index + word.length;
  }
  if (last < text.length) out.push({ text: text.slice(last), cls: null });
  return out;
}
