// Public record codec. Unsigned transport metadata is never part of a policy.
import {sha256} from '@noble/hashes/sha256';
import {bytesToHex, hexToBytes} from '@noble/hashes/utils';

const encoder = new TextEncoder();
const unsafe = new Set(['__proto__', 'prototype', 'constructor']);
const uint = /^(0|[1-9][0-9]*)$/;
const maxBytes = 2 * 1024 * 1024;
const invalid = 'Invalid or ambiguous record. Check the original file.';
const maxDepth = 24;
const maxItems = 125000;

export function ensure(ok, text = invalid) {
  if (!ok) throw new Error(text);
}

export function string(value, limit = 4096) {
  ensure(typeof value === 'string' && value.length <= limit);
  // TextEncoder replaces a lone surrogate. A different byte string must
  // never compare equal to the one reviewed.
  for (let i=0; i<value.length; i++) {
    const n = value.charCodeAt(i);
    if (n < 0xd800 || n > 0xdfff) continue;
    ensure(n <= 0xdbff);
    const next = value.charCodeAt(++i);
    ensure(next >= 0xdc00 && next <= 0xdfff);
  }
  return value;
}

export function utf8(s) {
  return encoder.encode(string(s, maxBytes));
}
export const hex = bytesToHex;

export function bytes(s, length) {
  ensure(typeof s === 'string' && s.length <= maxBytes && s.length % 2 === 0 &&
    !/[^0-9a-f]/.test(s) && (length === undefined || s.length === length * 2),
  'Use complete lowercase hexadecimal bytes.');
  return hexToBytes(s);
}

// A third party can include approximate displays next to an exact signed
// integer. Keep the token, but do not permit decimals or exponents to
// authorize a decision. Canonical project records cannot contain these.
class TransportNumber {
  constructor(token) {
    this.token = token;
    Object.freeze(this);
  }
  toString() { return this.token; }
}

export function intString(value, maximum = (1n << 64n) - 1n, minimum = 0n) {
  if (value instanceof TransportNumber) value = value.token;
  if (Number.isSafeInteger(value) && !Object.is(value, -0)) value = String(value);
  ensure(typeof value === 'string' && value.length <= 20 && uint.test(value) &&
    BigInt(value) >= minimum && BigInt(value) <= maximum, 'Use an exact unsigned integer in range.');
  return value;
}

export function signedDecimal(value) {
  if(value instanceof TransportNumber)value=value.token;
  if(Number.isSafeInteger(value) && !Object.is(value,-0))value=String(value);
  ensure(typeof value==='string' && /^(?:0|-?[1-9][0-9]{0,18})$/.test(value) &&
    BigInt(value)>=-(1n<<63n) && BigInt(value)<(1n<<63n),'Use an exact signed integer in range.');
  return value;
}

export function parseWire(input, options = {}) {
  const size = options.maxBytes === undefined ? maxBytes : options.maxBytes;
  ensure(Number.isSafeInteger(size) && size > 0 && size <= maxBytes);
  let text;
  if (input instanceof Uint8Array) {
    ensure(input.length <= size);
    try { text = new TextDecoder('utf-8', {fatal:true, ignoreBOM:true}).decode(input); }
    catch { throw new Error(invalid); }
  } else {
    text = string(input, size);
    ensure(utf8(text).length <= size);
  }
  let pos = 0, count = 0;
  function space() {
    while (text[pos] === ' ' || text[pos] === '\t' || text[pos] === '\r' || text[pos] === '\n') pos++;
  }
  function literal() {
    const start = pos;
    ensure(text[pos++] === '"');
    while (pos < text.length) {
      const c = text[pos++];
      if (c === '"') {
        let s;
        try { s = JSON.parse(text.slice(start, pos)); } catch { throw new Error(invalid); }
        return string(s, size);
      }
      if (c === '\\') pos++;
    }
    throw new Error(invalid);
  }
  const numbers = /-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[Ee][+-]?[0-9]+)?/y;
  function read(depth) {
    ensure(depth <= maxDepth && ++count <= maxItems);
    space();
    const c = text[pos];
    if (c === '"') return literal();
    if (c === '[' || c === '{') {
      pos++;
      const array = c === '[';
      const end = array ? ']' : '}';
      const result = array ? [] : Object.create(null);
      space();
      if (text[pos] === end) { pos++; return result; }
      for (;;) {
        if (array) result.push(read(depth+1));
        else {
          const key = literal();
          ensure(key.length <= 256 && !unsafe.has(key) && !Object.hasOwn(result, key));
          space();
          ensure(text[pos++] === ':');
          result[key] = read(depth+1);
        }
        space();
        if (text[pos] === end) { pos++; return result; }
        ensure(text[pos++] === ',');
        space();
      }
    }
    if (text.startsWith('true', pos)) { pos+=4; return true; }
    if (text.startsWith('false', pos)) { pos+=5; return false; }
    if (text.startsWith('null', pos)) { pos+=4; return null; }
    numbers.lastIndex = pos;
    const token = numbers.exec(text)?.[0];
    ensure(token && token !== '-0' && token.length <= 96);
    pos += token.length;
    const n = Number(token);
    if (Number.isSafeInteger(n) && String(n) === token) return n;
    ensure(options.transport === true);
    return new TransportNumber(token);
  }
  const result = read(0);
  space();
  ensure(pos === text.length);
  return result;
}

function recordKeys(value) {
  ensure(value && typeof value === 'object' && !Array.isArray(value) &&
    [Object.prototype, null].includes(Object.getPrototypeOf(value)));
  const keys = Reflect.ownKeys(value);
  ensure(keys.length <= maxItems);
  for (const k of keys) {
    string(k, 256);
    const d = Object.getOwnPropertyDescriptor(value, k);
    ensure(!unsafe.has(k) && d.enumerable && Object.hasOwn(d,'value'));
  }
  return keys;
}

export function fieldsOnly(obj, required, optional = []) {
  const keys = recordKeys(obj);
  const known = new Set(required.concat(optional));
  ensure(required.every(k => Object.hasOwn(obj,k)) && keys.every(k => known.has(k)));
  return obj;
}

export function canonical(value) {
  let count = 0, budget = maxBytes;
  function encode(v, depth) {
    ensure(depth <= maxDepth && ++count <= maxItems);
    if (v === null || typeof v === 'boolean') return JSON.stringify(v);
    if (typeof v === 'string') {
      budget -= string(v,maxBytes).length;
      ensure(budget >= 0);
      return JSON.stringify(v);
    }
    if (typeof v === 'number') {
      ensure(Number.isSafeInteger(v) && !Object.is(v,-0));
      return String(v);
    }
    if (Array.isArray(v)) {
      ensure(v.length <= maxItems && Reflect.ownKeys(v).length === v.length + 1);
      const parts = [];
      for (let i = 0; i < v.length; i++) {
        const d = Object.getOwnPropertyDescriptor(v,String(i));
        ensure(d?.enumerable && Object.hasOwn(d,'value'));
        parts.push(encode(d.value, depth+1));
      }
      return '[' + parts.join(',') + ']';
    }
    return '{' + recordKeys(v).sort().map(k => JSON.stringify(k) + ':' + encode(v[k], depth+1)).join(',') + '}';
  }
  const out = encode(value, 0);
  ensure(utf8(out).length <= maxBytes);
  return out;
}

export function snapshot(v) {
  const copy = parseWire(canonical(v));
  function freeze(o) {
    if (o && typeof o === 'object') {
      for (const item of Object.values(o)) freeze(item);
      Object.freeze(o);
    }
    return o;
  }
  return freeze(copy);
}

export function commit(kind, record) {
  ensure(typeof kind === 'string' && /^[a-z][a-z0-9.-]{0,40}$/.test(kind));
  return hex(sha256(utf8('covex/observation/1/' + kind + '\n' + canonical(record))));
}
