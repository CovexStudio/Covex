// ctorValues.js (buildform stream, gap G1). One encoder for constructor values of every SilverScript
// type, shared by the Build fields, the JSON box, "More contracts in this event" and the test bench.
//
// The compiler's portable form (silverscript CONSTRUCTOR_ARGS.md, checked on the live compile service
// 2026-12-10):
//   int, temporal          { kind: 'int',   value: -42 }
//   bool                   { kind: 'bool',  value: true }
//   byte                   { kind: 'byte',  value: 255 }
//   string                 { kind: 'text',  value: 'hello' }
//   byte[], byte[N], pubkey, sig, datasig   { kind: 'bytes', value: [1, 2, 3] }
//   any other array        { kind: 'array', value: [ ...portable values ] }
//   struct                 { kind: 'object', value: { field: portable value, ... } }
// Every value also carries `data` with the same content, so the older compiler that reads `data`
// gets the identical document (the trick silverContract.js already uses for scalars).
//
// Type text follows the grammar: base_type then any number of [size] suffixes, size being digits,
// a constant name or empty / _ for "any length". The LAST suffix is the outer list, so int[2][3] is
// three lists of two ints (verified on the compile service: three of two compiles, two of three is
// refused). byte[N] is a byte string, not a list, so byte[32][4] is four 32 byte strings.
//
// Values in the form are kept as plain data: a string for a scalar, an array for a list, an object
// for a struct. A list may also arrive as text (JSON, or items split by commas or new lines).

const SCALARS = new Set(['int', 'temporal', 'bool', 'byte', 'string', 'pubkey', 'sig', 'datasig']);
const FIXED = { pubkey: 32, sig: 65, datasig: 64 };

function withoutComments(source) {
  return String(source || '').replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/\/\/[^\n]*/g, ' ');
}

/** Structs and integer constants declared in a contract source, for resolving parameter types. */
export function sourceContext(source) {
  const text = withoutComments(source);
  const structs = {};
  const sre = /\bstruct\s+([A-Za-z_]\w*)\s*\{([^}]*)\}/g;
  let m;
  while ((m = sre.exec(text)) !== null) {
    const fields = [];
    for (const raw of m[2].split(';')) {
      const f = /^\s*(.+?)\s+([A-Za-z_]\w*)\s*$/.exec(raw);
      if (f) fields.push({ type: f[1].replace(/\s+/g, ''), name: f[2] });
    }
    structs[m[1]] = fields;
  }
  const constants = {};
  const cre = /\bint\s+constant\s+([A-Za-z_]\w*)\s*=\s*(\d+)\s*;/g;
  while ((m = cre.exec(text)) !== null) constants[m[1]] = Number(m[2]);
  return { structs, constants };
}

/**
 * The shape of one type. Shapes:
 *   { k: 'int' | 'temporal' | 'bool' | 'byte' | 'string' }
 *   { k: 'bytes', len: N | null, of: 'pubkey' | 'sig' | 'datasig' | 'byte' }
 *   { k: 'array', of: shape, len: N | null, sizeName?: 'N' }
 *   { k: 'struct', name, fields: [{ name, shape }] }
 *   { k: 'unknown', type }
 */
export function shapeOf(type, ctx = {}, depth = 0) {
  const t = String(type || '').replace(/\s+/g, '');
  const m = /^([A-Za-z_]\w*)((?:\[[A-Za-z0-9_]*\])*)$/.exec(t);
  if (!m || depth > 8) return { k: 'unknown', type: t };
  const base = m[1];
  const sizes = (m[2].match(/\[([A-Za-z0-9_]*)\]/g) || []).map((s) => s.slice(1, -1));
  let shape;
  if (base === 'byte' && sizes.length) {
    const first = sizes.shift();
    const len = sizeOf(first, ctx);
    shape = { k: 'bytes', of: 'byte', len: len.len, ...(len.name ? { sizeName: len.name } : {}) };
  } else if (FIXED[base]) {
    shape = { k: 'bytes', of: base, len: FIXED[base] };
  } else if (SCALARS.has(base)) {
    shape = { k: base };
  } else if (ctx.structs && ctx.structs[base]) {
    shape = { k: 'struct', name: base, fields: ctx.structs[base].map((f) => ({ name: f.name, shape: shapeOf(f.type, ctx, depth + 1) })) };
  } else {
    return { k: 'unknown', type: t };
  }
  for (const s of sizes) {
    const len = sizeOf(s, ctx);
    shape = { k: 'array', of: shape, len: len.len, ...(len.name ? { sizeName: len.name } : {}) };
  }
  return shape;
}

function sizeOf(text, ctx) {
  if (text === '' || text === '_') return { len: null };
  if (/^\d+$/.test(text)) return { len: Number(text) };
  const v = ctx.constants ? ctx.constants[text] : undefined;
  return Number.isInteger(v) ? { len: v } : { len: null, name: text };
}

/** True when the form needs a nested editor (a list or a struct) for this shape. */
export const isComposite = (shape) => shape && (shape.k === 'array' || shape.k === 'struct');

/** A short description of what a shape wants, for the hint under a field. */
export function describeShape(shape) {
  if (!shape) return '';
  switch (shape.k) {
    case 'int': return 'a whole number';
    case 'temporal': return 'a whole number (DAA score or milliseconds, as the contract reads it)';
    case 'bool': return 'true or false';
    case 'byte': return 'one byte, 0 to 255';
    case 'string': return 'text';
    case 'bytes':
      if (shape.of === 'pubkey') return 'a public key, 32 bytes as 64 hex characters';
      if (shape.of === 'sig') return 'a signature, 65 bytes as 130 hex characters';
      if (shape.of === 'datasig') return 'a data signature, 64 bytes as 128 hex characters';
      if (shape.len !== null) return `${shape.len} bytes, as ${shape.len * 2} hex characters`;
      return shape.sizeName ? `bytes, as hex (size ${shape.sizeName} is not a number in this source)` : 'any number of bytes, as hex characters';
    case 'array': {
      const each = describeShape(shape.of);
      if (shape.len !== null) return `${shape.len} ${shape.len === 1 ? 'item' : 'items'}, each ${each}`;
      return `a list of any length, each ${each}`;
    }
    case 'struct': return `${shape.name}: ${shape.fields.map((f) => f.name).join(', ')}`;
    default: return `the type ${shape.type} is not declared in this source`;
  }
}

/** The empty value a field starts from: a list of blanks for a fixed list, an object for a struct. */
export function blankValue(shape) {
  if (!shape) return '';
  if (shape.k === 'array') return shape.len !== null && shape.len <= 256 ? Array.from({ length: shape.len }, () => blankValue(shape.of)) : [];
  if (shape.k === 'struct') return Object.fromEntries(shape.fields.map((f) => [f.name, blankValue(f.shape)]));
  if (shape.k === 'bool') return 'false';
  return '';
}

function hexBytes(text) {
  const clean = String(text ?? '').trim().replace(/^0x/i, '').replace(/\s+/g, '');
  if (clean === '') return { error: 'enter the value as hex characters' };
  if (clean.length % 2 !== 0) return { error: 'hex needs an even number of characters' };
  if (!/^[0-9a-fA-F]+$/.test(clean)) return { error: 'only the characters 0-9 and a-f are hex' };
  const bytes = [];
  for (let i = 0; i < clean.length; i += 2) bytes.push(parseInt(clean.slice(i, i + 2), 16));
  return { bytes };
}

/** A list value that arrived as text: JSON, or items split by commas, semicolons or new lines. */
export function listFromText(text) {
  const t = String(text ?? '').trim();
  if (t === '') return [];
  if (t.startsWith('[')) {
    try { const v = JSON.parse(t); if (Array.isArray(v)) return v; } catch { /* fall through to splitting */ }
  }
  return t.split(/[\n,;]+/).map((x) => x.trim()).filter((x) => x !== '');
}

function portableItem(v) {
  return v && typeof v === 'object' && !Array.isArray(v) && typeof v.kind === 'string' && ('value' in v || 'data' in v);
}

const label = (path) => (path ? `${path}: ` : '');

/**
 * Encode one raw value for one shape. Returns { arg } or { error } (a sentence for the person typing,
 * with the item or field it is about in front, such as "keys item 3: ...").
 */
export function encodeValue(shape, raw, { dialect = 'portable', path = '' } = {}) {
  const both = (kind, value) => ({ arg: { kind, value, data: value } });
  if (portableItem(raw)) raw = fromPortable(shape, raw);
  switch (shape?.k) {
    case 'int':
    case 'temporal': {
      const text = String(raw ?? '').trim().replace(/_/g, '');
      if (text === '') return { error: `${label(path)}required` };
      if (!/^-?\d+$/.test(text)) return { error: `${label(path)}whole numbers only` };
      const n = Number(text);
      if (!Number.isSafeInteger(n)) return { error: `${label(path)}too large for this editor to encode exactly` };
      return both('int', n);
    }
    case 'bool': {
      const text = String(raw ?? '').trim().toLowerCase();
      if (raw === true || text === 'true' || text === '1' || text === 'yes') return both('bool', true);
      if (raw === false || text === 'false' || text === '0' || text === 'no' || text === '') return both('bool', false);
      return { error: `${label(path)}true or false` };
    }
    case 'byte': {
      const text = String(raw ?? '').trim();
      if (text === '') return { error: `${label(path)}required` };
      let n;
      if (/^\d+$/.test(text)) n = Number(text);
      else if (/^0x[0-9a-f]{1,2}$/i.test(text)) n = parseInt(text.slice(2), 16);
      else return { error: `${label(path)}a whole number from 0 to 255` };
      if (n > 255) return { error: `${label(path)}a byte is 0 to 255` };
      return both('byte', n);
    }
    case 'string':
      return both(dialect === 'legacy' ? 'string' : 'text', String(raw ?? ''));
    case 'bytes': {
      let bytes;
      if (Array.isArray(raw)) {
        if (!raw.every((n) => Number.isInteger(n) && n >= 0 && n < 256)) return { error: `${label(path)}a list of bytes holds whole numbers from 0 to 255` };
        bytes = raw.slice();
      } else {
        const parsed = hexBytes(raw);
        if (parsed.error) return { error: `${label(path)}${parsed.error}` };
        bytes = parsed.bytes;
      }
      if (shape.len !== null && bytes.length !== shape.len) {
        const name = shape.of === 'byte' ? `byte[${shape.len}]` : shape.of;
        return { error: `${label(path)}${name} is exactly ${shape.len} bytes (${shape.len * 2} hex characters), this is ${bytes.length}` };
      }
      if (dialect === 'legacy') return { error: `${label(path)}the connected compiler cannot take a byte value here` };
      return both('bytes', bytes);
    }
    case 'array': {
      const list = Array.isArray(raw) ? raw : listFromText(raw);
      if (shape.len === null && shape.sizeName) return { error: `${label(path)}the size ${shape.sizeName} is not a number constant in this source` };
      if (shape.len !== null && list.length !== shape.len) return { error: `${label(path)}needs exactly ${shape.len} ${shape.len === 1 ? 'item' : 'items'}, this has ${list.length}` };
      const items = [];
      for (let i = 0; i < list.length; i += 1) {
        const r = encodeValue(shape.of, list[i], { dialect, path: `${path ? `${path} ` : ''}item ${i + 1}` });
        if (r.error) return r;
        items.push(r.arg);
      }
      return both('array', items);
    }
    case 'struct': {
      let obj = raw;
      if (typeof obj === 'string') {
        try { obj = JSON.parse(obj || '{}'); } catch { return { error: `${label(path)}write ${shape.name} as an object of its fields` }; }
      }
      if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return { error: `${label(path)}write ${shape.name} as an object of its fields` };
      const extra = Object.keys(obj).filter((k) => !shape.fields.some((f) => f.name === k));
      if (extra.length) return { error: `${label(path)}${shape.name} has no field named ${extra[0]}` };
      const value = {};
      for (const f of shape.fields) {
        const r = encodeValue(f.shape, obj[f.name], { dialect, path: `${path ? `${path}.` : ''}${f.name}` });
        if (r.error) return r;
        value[f.name] = r.arg;
      }
      return both('object', value);
    }
    default:
      return { error: `${label(path)}the type ${shape?.type || '?'} is not declared in this source, so its value cannot be written` };
  }
}

const hexOf = (list) => list.map((n) => Number(n).toString(16).padStart(2, '0')).join('');

/**
 * A value in any accepted JSON spelling back to the plain form value: a portable { kind, value }
 * (or { kind, data }), a number, a bool, hex text, a list of byte numbers, a plain list or object.
 * Throws a short sentence when the value cannot fit the shape.
 */
export function fromPortable(shape, v) {
  if (v && typeof v === 'object' && !Array.isArray(v) && typeof v.kind === 'string' && ('value' in v || 'data' in v)) v = 'value' in v ? v.value : v.data;
  else if (v && typeof v === 'object' && !Array.isArray(v) && 'hex' in v && Object.keys(v).length === 1) v = v.hex;
  if (v === null || v === undefined) return blankValue(shape);
  switch (shape?.k) {
    case 'int': case 'temporal': case 'byte':
      if (typeof v === 'number' || typeof v === 'bigint') return String(v);
      if (typeof v === 'string') return v.trim();
      throw new Error('is a number');
    case 'bool':
      if (typeof v === 'boolean') return v ? 'true' : 'false';
      if (typeof v === 'number') return v ? 'true' : 'false';
      if (typeof v === 'string') return /^(true|1)$/i.test(v.trim()) ? 'true' : 'false';
      throw new Error('is true or false');
    case 'string':
      if (typeof v === 'string' || typeof v === 'number') return String(v);
      throw new Error('is text');
    case 'bytes':
      if (Array.isArray(v) && v.every((n) => Number.isInteger(n) && n >= 0 && n < 256)) return hexOf(v);
      if (typeof v === 'string') return v.trim().replace(/^0x/i, '');
      throw new Error('is bytes, as hex or a list of numbers from 0 to 255');
    case 'array': {
      const list = Array.isArray(v) ? v : typeof v === 'string' ? listFromText(v) : null;
      if (!list) throw new Error('is a list');
      return list.map((x, i) => {
        try { return fromPortable(shape.of, x); } catch (e) { throw new Error(`item ${i + 1} ${e.message}`, { cause: e }); }
      });
    }
    case 'struct': {
      if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error(`is a ${shape.name} object`);
      const out = {};
      for (const f of shape.fields) {
        try { out[f.name] = fromPortable(f.shape, v[f.name]); } catch (e) { throw new Error(`field ${f.name} ${e.message}`, { cause: e }); }
      }
      const extra = Object.keys(v).filter((k) => !shape.fields.some((f) => f.name === k));
      if (extra.length) throw new Error(`has no field named ${extra[0]}`);
      return out;
    }
    default:
      if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') return String(v);
      throw new Error('holds a value this form cannot read');
  }
}

/** The plain JSON a person would write for the current value: numbers, bools, hex, lists, objects. */
export function toPlain(shape, raw) {
  switch (shape?.k) {
    case 'int': case 'temporal': case 'byte': {
      const t = String(raw ?? '').trim();
      return /^-?\d+$/.test(t) && Number.isSafeInteger(Number(t)) ? Number(t) : t;
    }
    case 'bool': return raw === true || /^(true|1)$/i.test(String(raw ?? '').trim());
    case 'array': {
      const list = Array.isArray(raw) ? raw : listFromText(raw);
      return list.map((x) => toPlain(shape.of, x));
    }
    case 'struct': {
      const obj = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
      return Object.fromEntries(shape.fields.map((f) => [f.name, toPlain(f.shape, obj[f.name])]));
    }
    default: return String(raw ?? '');
  }
}

/** True when a value has nothing typed in it yet (an empty field, or a list or struct of empty fields). */
export function isBlank(raw) {
  if (Array.isArray(raw)) return raw.every(isBlank);
  if (raw && typeof raw === 'object') return Object.values(raw).every(isBlank);
  return String(raw ?? '').trim() === '';
}

/** Parameters of `contract Name(...)` with their shapes resolved against the same source. */
export function paramsWithShapes(source, params) {
  const ctx = sourceContext(source);
  return (params || []).map((p) => ({ ...p, shape: shapeOf(p.type, ctx) }));
}
