// silverContract.js - pure helpers the Build page's editor needs to be usable:
// reading a contract's constructor signature out of the source, encoding values
// for it, colouring the source, and finding the line a compiler error points at.
// No React, no fetches, unit-tested in isolation.
//
// WHY THE CONSTRUCTOR HALF EXISTS AT ALL. The editor used to POST `{source}` and
// nothing else, so every SilverScript contract that declares constructor
// parameters answered
//
//     this contract declares 1 constructor parameter(s) but 0 were supplied
//
// and could not be compiled from this page by any means. That is most real
// covenants: a vault is keyed to an owner, a timelock to a deadline, an escrow
// to two parties. The API has taken `constructor_args` the whole time
// (backend/src/main.rs CompileRequest); only the editor had no way to send them.
//
// THE TWO ENCODINGS ARE BOTH REAL AND BOTH NECESSARY. silverc changed how it
// reads these values between the binary installed on the box and the v1 release,
// and the spellings collide. Verified 2026-09-11 against both binaries:
//
//   installed   an AST expression node. Content key `data`. Its `kind` set is
// int, bool, byte, string, array,... and has NO bytes variant, so
//               a pubkey/sig/byte[N] argument cannot be expressed at all.
//   v1.0.0      a portable ABI value. Content key `value`. Its `kind` set is
//               int, bool, byte, text, bytes, array, object.
//
// `int`, `bool` and `byte` are spelled the same in both, and serde's adjacently
// tagged representation ignores the content key it was not told to read, so ONE
// document carrying both `value` and `data` compiles byte for byte identically on
// either binary. That covers the common case in a single request.
//
// `string` and the byte-shaped types are the ones that genuinely differ, so this
// module describes BOTH encodings and the caller tries them in order. A retry is
// honest where a guess is not: neither the browser nor this module can see which
// binary answers, and inventing a version probe would be a second thing to rot.

import { sourceContext, shapeOf, encodeValue, describeShape, isComposite } from './ctorValues.js';

// ── the contract signature ────────────────────────────────────────────────

// Scan once so an embedded comment opener cannot hide the real header.
// Only inspect this copy. The editor and compiler use the original source.
function declarationText(source) {
  return String(source || '')
    .replace(/\/\*[\s\S]*?(?:\*\/|$)|\/\/[^\n]*|;;[^\n]*|"(?:\\[\s\S]|[^"\\])*(?:"|$)/g, ' ')
    .replace(/\s+/g, ' ');
}

/** Split a parameter list on commas that are not inside brackets. */
function splitParams(list) {
  const out = [];
  let depth = 0;
  let current = '';
  for (const ch of list) {
    if (ch === '[' || ch === '(' || ch === '<') depth += 1;
    else if (ch === ']' || ch === ')' || ch === '>') depth -= 1;
    if (ch === ',' && depth === 0) {
      out.push(current);
      current = '';
      continue;
    }
    current += ch;
  }
  out.push(current);
  return out.map((p) => p.trim()).filter(Boolean);
}

/**
 * The contract name and constructor parameters the source declares, or null when
 * the source declares no contract (the Covex DSL path, or an empty buffer).
 *
 * `contract Vault(int limit, byte[4] tag)` -> { name: 'Vault', params: [...] }
 * `contract Vault()` -> { name: 'Vault', params: [] }
 */
export function parseContractSignature(source) {
  const clean = declarationText(source);
  // A pragma terminator is a legal boundary on the same line. The pinned
  // grammar also permits an adjacent keyword and identifier at file start.
  const m = /(?:^|[;}]) *contract *([A-Za-z_]\w*) *\(([^(){}]*)\)/.exec(clean);
  if (!m) return null;
  const params = [];
  const ctx = sourceContext(clean);
  const list = m[2].trim();
  if (list && list.replace(/,$/, '').split(',').some(p => !p.trim())) {
    return { name: m[1], params: [], unparsed: list };
  }
  for (const raw of splitParams(list)) {
    // A closing array bracket also separates a type from its field name.
    const spaced = raw.replace(/\](?=[A-Za-z_])/g, '] ');
    const p = /^(.+?) +([A-Za-z_]\w*)$/.exec(spaced);
    if (!p) return { name: m[1], params: [], unparsed: raw };
    const param = { type: p[1].trim().replace(/ *(\[|\]) */g, '$1'), name: p[2] };
    // G1: the resolved shape (lists, structs, constant sizes) rides along, not enumerable, so the
    // plain { type, name } rows stay exactly what callers and tests compare.
    Object.defineProperty(param, 'shape', { value: shapeOf(param.type, ctx), enumerable: false, writable: true, configurable: true });
    params.push(param);
  }
  return { name: m[1], params };
}

// ── encoding a value for one parameter ────────────────────────────────────

/** How many bytes a byte-shaped type requires, or null when it is unconstrained. */
function fixedByteLength(type) {
  if (type === 'pubkey') return 32;
  if (type === 'sig') return 65;
  if (type === 'datasig') return 64;
  const m = /^byte\[(\d+)\]$/.exec(type);
  return m ? Number(m[1]) : null;
}

/** True when the type is carried as a byte array rather than a scalar. */
export function isByteShaped(type) {
  return /^byte\[\d*\]$/.test(type) || type === 'pubkey' || type === 'sig' || type === 'datasig';
}

/** The input affordance a parameter deserves: a checkbox, hex, or a plain field. */
export function inputKindFor(type) {
  const shape = typeof type === 'object' && type ? (type.shape || shapeOf(type.type)) : shapeOf(type);
  if (typeof type === 'object' && type) type = type.type;
  if (shape.k === 'array') return 'array';
  if (shape.k === 'struct') return 'struct';
  if (type === 'bool') return 'bool';
  if (isByteShaped(type)) return 'hex';
  if (type === 'int' || type === 'temporal' || type === 'byte') return 'number';
  if (type === 'string') return 'text';
  return 'unsupported';
}

/** A short, honest hint under a field: what this parameter wants. */
export function hintFor(type) {
  if (typeof type === 'object' && type) {
    if (type.shape && type.shape.k !== 'unknown') return describeShape(type.shape);
    type = type.type;
  }
  const shape = shapeOf(type);
  if (isComposite(shape)) return describeShape(shape);
  const n = fixedByteLength(type);
  if (n !== null) return `${n} bytes, as ${n * 2} hex characters`;
  if (type === 'byte[]') return 'any number of bytes, as hex characters';
  if (type === 'byte') return 'one byte, 0 to 255';
  if (type === 'temporal') return 'milliseconds since the epoch';
  if (type === 'int') return 'a whole number';
  if (type === 'bool') return 'true or false';
  if (type === 'string') return 'text';
  return 'this editor cannot encode this type yet';
}

function hexToBytes(text) {
  const clean = String(text || '').trim().replace(/^0x/i, '').replace(/\s+/g, '');
  if (clean.length === 0) return { error: 'enter the value as hex characters' };
  if (clean.length % 2 !== 0) return { error: 'hex needs an even number of characters' };
  if (!/^[0-9a-fA-F]+$/.test(clean)) return { error: 'only the characters 0-9 and a-f are hex' };
  const bytes = [];
  for (let i = 0; i < clean.length; i += 2) bytes.push(parseInt(clean.slice(i, i + 2), 16));
  return { bytes };
}

/**
 * Encode one value for one parameter, in one of the two spellings.
 *
 * `dialect` is 'portable' (silverc v1) or 'legacy' (the binary on the box).
 * Returns `{ arg }` or `{ error }`; the error is what the field shows, and it is
 * written for the person typing, not for a log.
 */
export function encodeArg(type, raw, dialect = 'portable') {
  const both = (kind, value) => ({ arg: { kind, value, data: value } });
  if (typeof type === 'object' && type) {
    // A parameter row from parseContractSignature: its shape knows the struct fields and constant
    // sizes declared in the same source. Scalars keep the long-standing path below.
    const text = String(type.type || '').replace(/\s+/g, '');
    const shape = type.shape || shapeOf(text);
    const plainBytes = /^byte\[\d*\]$/.test(text) || /^(pubkey|sig|datasig)$/.test(text);
    if (isComposite(shape) || (shape.k === 'bytes' && !plainBytes)) return encodeValue(shape, raw, { dialect });
    type = text;
  }

  if (type === 'int' || type === 'temporal') {
    const text = String(raw ?? '').trim().replace(/_/g, '');
    if (text === '') return { error: 'required' };
    if (!/^-?\d+$/.test(text)) return { error: 'whole numbers only' };
    const n = Number(text);
    if (!Number.isSafeInteger(n)) return { error: 'too large for this editor to encode exactly' };
    return both('int', n);
  }

  if (type === 'bool') {
    return both('bool', raw === true || raw === 'true');
  }

  if (type === 'byte') {
    const text = String(raw ?? '').trim();
    if (text === '') return { error: 'required' };
    if (!/^\d+$/.test(text)) return { error: 'a whole number from 0 to 255' };
    const n = Number(text);
    if (n > 255) return { error: 'a byte is 0 to 255' };
    return both('byte', n);
  }

  if (type === 'string') {
    // The one scalar whose tag differs: `string` on the installed binary,
    // `text` on v1. Nothing else about it changed.
    return both(dialect === 'legacy' ? 'string' : 'text', String(raw ?? ''));
  }

  if (isByteShaped(type)) {
    const parsed = hexToBytes(raw);
    if (parsed.error) return { error: parsed.error };
    const want = fixedByteLength(type);
    if (want !== null && parsed.bytes.length !== want) {
      return { error: `${type} is exactly ${want} bytes (${want * 2} hex characters), this is ${parsed.bytes.length}` };
    }
    if (dialect === 'legacy') {
      // The installed compiler has no bytes variant at all, so there is nothing
      // honest to send. Say so rather than shipping a document it will reject
      // with a message about serde variants.
      return { error: `the connected compiler cannot take a ${type} constructor argument` };
    }
    return both('bytes', parsed.bytes);
  }

  // G1: lists of any type (nested, fixed or any length) and structs. A shape resolved against the
  // source (struct fields, constant sizes) comes in as `type.shape`; a bare type is resolved alone.
  const shape = typeof type === 'object' && type ? (type.shape || shapeOf(type.type)) : shapeOf(type);
  if (shape.k === 'unknown') {
    return { error: `this editor cannot encode a ${shape.type} value: no struct ${shape.type} is declared in this source` };
  }
  return encodeValue(shape, raw, { dialect });
}

/** The dialects to try, in order. The first that the compiler accepts wins. */
export const DIALECTS = ['portable', 'legacy'];

/**
 * Encode every parameter, or report which fields are wrong.
 * Returns `{ args }` or `{ errors: { [paramName]: message } }`.
 */
export function buildConstructorArgs(params, values, dialect = 'portable') {
  const args = [];
  const errors = {};
  for (const p of params) {
    const { arg, error } = encodeArg(p.shape ? p : p.type, values[p.name], dialect);
    if (error) errors[p.name] = error;
    else args.push(arg);
  }
  if (Object.keys(errors).length > 0) return { errors };
  return { args };
}

/** A contract with no constructor can compile immediately. A constructor compiles
 *  only when every field encodes. A blank pubkey is not ready. */
export function constructorArgsReady(params, values) {
  if (!params || params.length === 0) return true;
  return !buildConstructorArgs(params, values, 'portable').errors;
}

/** True when a compiler message means "I did not understand that argument shape". */
export function isDialectRejection(message) {
  return /unknown variant|missing field|invalid type: |unknown field/i.test(String(message || ''));
}

// ── reading the compiler's diagnostic ─────────────────────────────────────

/**
 * The 1-based line a compiler message points at, or null.
 *
 * silverc's parse errors carry a pest span header, verified against the live
 * compiler 2026-09-11:
 *
 * compile error: parse error: --> 5:17
 *
 * Only that shape is read. Guessing a line from any number in the message would
 * happily point at the column, or at a number from the source quoted underneath.
 */
export function diagnosticLine(message) {
  const m = /-->\s*(\d+):(\d+)/.exec(String(message || ''));
  if (!m) return null;
  const line = Number(m[1]);
  return Number.isInteger(line) && line > 0 ? line : null;
}

/** The character range of a 1-based line within `source`, or null. */
export function lineRange(source, line) {
  const text = String(source || '');
  const lines = text.split('\n');
  if (!Number.isInteger(line) || line < 1 || line > lines.length) return null;
  let start = 0;
  for (let i = 0; i < line - 1; i += 1) start += lines[i].length + 1;
  return { start, end: start + lines[line - 1].length };
}

// ── colouring the source ──────────────────────────────────────────────────

// These are lexical cues only. Compiler acceptance and network support are
// determined elsewhere. Structural roles are derived from the display tokens,
// never by scanning user text inside a comment or quoted literal.
const KEYWORDS = new Set([
  'pragma', 'contract', 'entry', 'function', 'require', 'if', 'else', 'return',
  'struct', 'constant', 'new',
]);
const ARGENT = new Set(['app', 'fn', 'state', 'actor', 'owns', 'consumes', 'emits', 'become', 'none']);
const TYPES = ['int', 'bool', 'string', 'byte', 'pubkey', 'sig', 'datasig', 'temporal'];
const TYPE_DECL = new Set(['contract', 'struct', 'app', 'state', 'actor']);
const CALL_DECL = new Set(['entry', 'function', 'fn']);

const TOKEN = new RegExp(
  [
    '(?<comment>\\/\\*[\\s\\S]*?(?:\\*\\/|$)|\\/\\/[^\\n]*|;;[^\\n]*)',
    '(?<string>"(?:[^"\\\\\\n]|\\\\.)*"|\'(?:[^\'\\\\\\n]|\\\\.)*\')',
    '(?<builtin>\\b(?:this|tx)\\.[A-Za-z_][\\w.]*|\\bOp[A-Z]\\w*)',
    '(?<number>\\b(?:0[xX][\\da-fA-F_]+|\\d[\\d_]*)\\b)',
    '(?<operator>[+*%=<>!&|^~?:-]+|/|[(){}\\[\\],;])',
    '(?<ident>\\b[A-Za-z_]\\w*\\b)',
  ].join('|'),
  'g'
);

const CLASS_FOR = {
  comment: 'sv-comment',
  string: 'sv-string',
  builtin: 'sv-builtin',
  number: 'sv-number',
};

/**
 * Split source into `{ text, cls }` segments for the highlight overlay.
 *
 * Returns segments covering the WHOLE input, in order and without loss, so the
 * overlay can never drift from the textarea underneath it: joining every `text`
 * back together reproduces the source exactly. That property is what the test
 * checks, because a highlighter that silently drops a character moves every
 * following line and puts the caret in the wrong place.
 */
export function highlightSegments(source, language = 'silver') {
  const text = String(source || '');
  const out = [];
  const types = new Set(TYPES);
  const params = new Set();
  const constructorParams = new Set();
  const constants = new Set();
  let signature = '';
  let previous, before;
  let last = 0;
  let m;
  TOKEN.lastIndex = 0;
  while ((m = TOKEN.exec(text)) !== null) {
    if (m.index > last) out.push({ text: text.slice(last, m.index), cls: null });
    const groups = m.groups || {};
    let cls = null;
    if (groups.comment) cls = CLASS_FOR.comment;
    else if (groups.string) cls = CLASS_FOR.string;
    else if (groups.builtin) cls = CLASS_FOR.builtin;
    else if (groups.number) cls = CLASS_FOR.number;
    else if (groups.operator) cls = 'sv-operator';
    const word = m[0];
    if (groups.ident) {
      if (KEYWORDS.has(word) || (language === 'argent' && ARGENT.has(word))) cls = 'sv-keyword';
      else if (previous?.cls === 'sv-keyword' && TYPE_DECL.has(previous.text)) {
        types.add(word);
        cls = 'sv-type';
      } else if (types.has(word)) cls = 'sv-type';
      else if (CALL_DECL.has(previous?.text) || /^\s*\(/.test(text.slice(TOKEN.lastIndex))) cls = 'sv-function';
      else if (signature && (previous?.cls === 'sv-type' || previous?.text === ']')) {
        (signature === 'contract' ? constructorParams : params).add(word);
        cls = 'sv-param';
      } else if (params.has(word) || constructorParams.has(word)) cls = 'sv-param';
      else if (word === 'true' || word === 'false' || constants.has(word)
          || previous?.text === 'constant' || before?.text === 'constant' || /^[A-Z][A-Z_0-9]+$/.test(word)) {
        constants.add(word);
        cls = 'sv-constant';
      } else cls = 'sv-variable';
    }
    const token = {text: word, cls};
    out.push(token);
    if (!groups.comment) {
      if (word === '(' && (CALL_DECL.has(before?.text) || before?.text === 'contract')) {
        signature = before.text;
        params.clear();
        if (signature === 'contract') constructorParams.clear();
      } else if (word === ')') signature = '';
      before = previous;
      previous = token;
    }
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push({ text: text.slice(last), cls: null });
  return out;
}
