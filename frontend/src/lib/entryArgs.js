// Typed entry arguments, readable entry names, the default button text, and the
// state view (R1-G7, R1-G8, R2-G1, R1-G11).
//
// Types come from the compiler ABI ({ kind, len, item, name }) and are kept as a
// short text so stored entries stay plain: int, bool, pubkey, sig, datasig, bytes,
// string, fixed_bytes(N), array(T) for a dynamic array, array(T,N) for a fixed one,
// and State for the covenant's own state struct.
// Nothing here signs, fetches, or sends KAS. A sig argument is the wallet's to fill.
import { validateButtonLabel } from './studioLabels.js';
import { decodeStatePrefix } from './decodeStatePrefix.js';

const SIMPLE = new Set(['int', 'bool', 'pubkey', 'sig', 'datasig', 'bytes', 'string']);

/** ABI type object (or a kind string) to the stored type text. */
export function typeText(type) {
  if (type == null) return '';
  if (typeof type === 'string') return type.trim();
  if (typeof type !== 'object') return '';
  const kind = String(type.kind || '').trim();
  if (kind === 'integer') return 'int';
  if (kind === 'signature') return 'sig';
  // A single byte argument is a one byte push (silverc checks its size is 1).
  if (kind === 'byte') return 'fixed_bytes(1)';
  if (kind === 'fixed_bytes') return Number.isInteger(type.len) && type.len > 0 ? `fixed_bytes(${type.len})` : 'bytes';
  if (kind === 'dynamic_array') return `array(${typeText(type.item) || 'bytes'})`;
  if (kind === 'array' || kind === 'fixed_array') {
    const item = typeText(type.item) || 'bytes';
    return Number.isInteger(type.len) && type.len > 0 ? `array(${item},${type.len})` : `array(${item})`;
  }
  if (kind === 'struct') return String(type.name || 'State').trim() || 'State';
  return kind;
}

/** Stored type text back to { kind, len, item }. Unknown text is plain text. */
export function parseArgType(text) {
  const t = String(text || '').trim();
  if (!t) return { kind: 'text' };
  if (SIMPLE.has(t)) return { kind: t };
  if (t === 'integer') return { kind: 'int' };
  if (t === 'State') return { kind: 'state' };
  if (t === 'byte') return { kind: 'fixed_bytes', len: 1 };
  let m = /^fixed_bytes\((\d+)\)$/.exec(t) || /^byte\[(\d+)\]$/.exec(t) || /^bytes(\d+)$/.exec(t);
  if (m) return { kind: 'fixed_bytes', len: Number(m[1]) };
  if (t === 'fixed_bytes' || t === 'byte[]') return { kind: 'bytes' };
  m = /^array\((.+?)(?:,(\d+))?\)$/.exec(t);
  if (m) return { kind: 'array', item: parseArgType(m[1]), len: m[2] ? Number(m[2]) : null };
  m = /^(.+)\[(\d*)\]$/.exec(t);
  if (m) return { kind: 'array', item: parseArgType(m[1]), len: m[2] ? Number(m[2]) : null };
  return { kind: 'text', name: t };
}

/** Words a visitor reads for a type. */
export function typeLabel(text) {
  const t = parseArgType(text);
  switch (t.kind) {
    case 'int': return 'whole number';
    case 'bool': return 'yes or no';
    case 'pubkey': return 'public key, 32 bytes';
    case 'sig': return 'signature from your wallet';
    case 'datasig': return 'data signature, 64 bytes';
    case 'bytes': return 'bytes as hex';
    case 'string': return 'text';
    case 'fixed_bytes': return t.len === 1 ? '1 byte as hex' : `${t.len} bytes as hex`;
    case 'state': return 'next state';
    case 'array': return `list of ${typeLabel(itemText(t.item))}${t.len ? `, ${t.len} items` : ''}`;
    default: return t.name || 'text';
  }
}

function itemText(item) {
  if (!item) return 'bytes';
  if (item.kind === 'fixed_bytes') return `fixed_bytes(${item.len})`;
  if (item.kind === 'state') return 'State';
  if (item.kind === 'array') return `array(${itemText(item.item)}${item.len ? `,${item.len}` : ''})`;
  return item.kind === 'text' ? (item.name || 'string') : item.kind;
}

const HEX = /^[0-9a-f]*$/;

/** Check one value for one parsed type. Values are strings, arrays, or objects. */
export function checkArgValue(type, value, stateFields = []) {
  const t = typeof type === 'string' ? parseArgType(type) : (type || { kind: 'text' });
  if (t.kind === 'sig') return { ok: true, value: '', wallet: true };
  if (t.kind === 'array') {
    const rows = Array.isArray(value) ? value : [];
    if (t.len && rows.length !== t.len) return { ok: false, reason: `This list takes exactly ${t.len} items.` };
    const out = [];
    for (let i = 0; i < rows.length; i += 1) {
      const one = checkArgValue(t.item, rows[i], stateFields);
      if (!one.ok) return { ok: false, reason: `Item ${i + 1}: ${one.reason}` };
      out.push(one.wallet ? '' : one.value);
    }
    return { ok: true, value: out };
  }
  if (t.kind === 'state') {
    const fields = Array.isArray(stateFields) ? stateFields : [];
    if (!fields.length) {
      const hex = String(value || '').trim().toLowerCase().replace(/^0x/, '');
      if (!hex || hex.length % 2 || !HEX.test(hex)) return { ok: false, reason: 'Enter the next state as hex bytes.' };
      return { ok: true, value: hex };
    }
    const given = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
    const out = {};
    for (const field of fields) {
      const one = checkArgValue(field.type, given[field.name], []);
      if (!one.ok) return { ok: false, reason: `${field.name}: ${one.reason}` };
      out[field.name] = one.value;
    }
    return { ok: true, value: out };
  }
  const text = String(value ?? '').trim();
  if (t.kind === 'int') return /^-?\d+$/.test(text) ? { ok: true, value: text } : { ok: false, reason: 'Enter a whole number.' };
  if (t.kind === 'bool') return text === 'true' || text === 'false' ? { ok: true, value: text } : { ok: false, reason: 'Pick yes or no.' };
  const bytesOf = (n) => {
    const hex = text.toLowerCase().replace(/^0x/, '');
    if (!HEX.test(hex) || hex.length % 2) return { ok: false, reason: 'Enter hex bytes.' };
    if (n && hex.length !== n * 2) return { ok: false, reason: `Enter exactly ${n} bytes (${n * 2} hex characters).` };
    if (!n && !hex.length) return { ok: false, reason: 'Enter hex bytes.' };
    return { ok: true, value: hex };
  };
  if (t.kind === 'pubkey') return bytesOf(32);
  if (t.kind === 'datasig') return bytesOf(64);
  if (t.kind === 'fixed_bytes') return bytesOf(t.len);
  if (t.kind === 'bytes') return bytesOf(0);
  return text ? { ok: true, value: text } : { ok: false, reason: 'Enter a value.' };
}

function words(raw) {
  const spaced = String(raw || '')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/_+/g, ' ')
    .trim()
    .toLowerCase();
  return spaced ? spaced[0].toUpperCase() + spaced.slice(1) : '';
}

/**
 * A readable name for an entry. Generated names (__leader_transfer, __delegate,
 * __covenant_entrypoint_auth_increment) read as the policy function they serve.
 * `meta` may carry the compiler maps cov_decl_to_abi and delegate_entry_abi.
 * The raw name stays the one the request uses.
 */
export function humanEntryLabel(name, meta = {}) {
  const raw = String(name || '');
  const policyOf = meta && typeof meta.cov_decl_to_abi === 'object' && meta.cov_decl_to_abi
    ? Object.entries(meta.cov_decl_to_abi).find(([, abiName]) => abiName === raw)?.[0] || ''
    : '';
  const isDelegate = raw === meta?.delegate_entry_abi || /^__delegate$/.test(raw);
  if (isDelegate) return { label: 'Companion input', raw, role: 'delegate', note: 'Spends a companion input of the leader entry in the same transaction.' };
  let base = policyOf;
  let role = policyOf ? 'policy' : 'entry';
  if (!base && raw.startsWith('__')) {
    base = raw.replace(/^__+/, '').replace(/^covenant_entrypoint_/, '').replace(/^(auth|cov)_/, '');
    role = 'policy';
  }
  if (/^__leader_/.test(raw)) {
    return { label: words(policyOf || raw.replace(/^__leader_/, '')), raw, role: 'leader', note: 'The leader input of this covenant. Companion inputs spend with it.' };
  }
  return { label: words(base || raw) || raw, raw, role };
}

/** Button text when the developer typed none: the readable name, else Run <name>. */
export function defaultEntryButtonText(entryName, meta = {}) {
  const { label } = humanEntryLabel(entryName, meta);
  for (const text of [label, `Run ${label}`, `Run ${String(entryName || '').replace(/^_+/, '')}`]) {
    const checked = validateButtonLabel(text);
    if (checked.ok) return checked.label;
  }
  return 'Run this entry';
}

/**
 * State fields declared at the top of the contract body, in order:
 * `int step = initStep;` `pubkey holder = initHolder;` `byte[32] root = r;`
 */
export function stateFieldsFromSource(source) {
  const text = String(source || '').replace(/\/\/[^\n]*/g, '');
  const head = /\bcontract\s+[A-Za-z_]\w*\s*\([^)]*\)\s*\{/.exec(text);
  if (!head) return [];
  const out = [];
  let depth = 1;
  let i = head.index + head[0].length;
  let stmt = '';
  for (; i < text.length && depth > 0; i += 1) {
    const ch = text[i];
    if (ch === '{') { depth += 1; stmt = ''; continue; }
    if (ch === '}') { depth -= 1; stmt = ''; continue; }
    if (depth !== 1) continue;
    if (ch === ';') {
      const m = /^\s*([A-Za-z_][\w]*(?:\[\d*\])?)\s+([A-Za-z_]\w*)\s*=/.exec(stmt);
      if (m && !/^(require|return)$/.test(m[1])) out.push({ name: m[2], type: m[1] === 'byte[]' ? 'bytes' : m[1] });
      stmt = '';
      continue;
    }
    stmt += ch;
    if (/\b(entry|function)\s+[A-Za-z_]\w*\s*\($/.test(stmt)) stmt = '';
  }
  return out;
}

/** runtime_state.fields from a compile, as { name, type } rows with type text. */
export function stateFieldsFromCompile(runtimeState) {
  const fields = Array.isArray(runtimeState?.fields) ? runtimeState.fields : [];
  return fields.map((f) => ({ name: String(f?.name || ''), type: typeText(f?.type) })).filter((f) => f.name);
}

function decodeKind(typeText_) {
  const t = parseArgType(typeText_);
  return t.kind === 'int' ? 'int' : 'bytes';
}

/**
 * The state a redeem carries, decoded. Fields name the rows when they match the
 * bytes; otherwise the rows stay int or hex. Never builds or sends anything.
 */
export function lockStateView({ redeemHex = '', fields = [], span = null } = {}) {
  const named = (Array.isArray(fields) ? fields : []).map((f) => ({ name: f.name, kind: decodeKind(f.type) }));
  const read = decodeStatePrefix({ redeemHex, span, fields: named.length ? named : null });
  if (!read.decoded) return { ok: false, rows: [], reason: read.reason };
  const types = new Map((fields || []).map((f) => [f.name, f.type]));
  const rows = read.fields.map((row, index) => ({
    name: row.name || `Field ${index + 1}`,
    type: types.get(row.name) || row.kind,
    value: row.kind === 'bytes' && types.get(row.name) === 'bool' ? row.text : row.text,
  }));
  return { ok: true, rows, named: rows.some((r) => !/^Field \d+$/.test(r.name)), bytes: read.stateHex.length / 2 };
}
