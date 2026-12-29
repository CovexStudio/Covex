// claimModel.js (, 2026-11-26). Pure helpers for the Claim page and
// for the site of a claimed covenant: input parsing, script hashing, pushes and keys, state
// decoding, constructor values for silverc, and the site model built from the spec. No I/O.
import { blake2b } from '@noble/hashes/blake2b';
import { schnorr } from '@noble/curves/secp256k1';
import { ADDRESS_VERSION, decodeKaspaAddress, encodeKaspaAddress } from '../multiparty/kaspaAddress.js';
import { humanName } from '../covenantSpec/extract.js';
import { exactKasFromSompi } from '../deployQuote.js';
import { uint64 } from '../exactUint.js';

export const hexToBytes = (h) => {
  const s = String(h || '').trim().replace(/^0x/i, '').toLowerCase();
  if (!/^([0-9a-f]{2})*$/.test(s)) return null;
  const o = new Uint8Array(s.length / 2);
  for (let i = 0; i < o.length; i += 1) o[i] = parseInt(s.slice(i * 2, i * 2 + 2), 16);
  return o;
};
export const bytesToHex = (b) => Array.from(b || [], (x) => x.toString(16).padStart(2, '0')).join('');
export const isHex64 = (v) => /^[0-9a-f]{64}$/i.test(String(v || '').trim());

/** blake2b-256 of the redeem: the P2SH script hash. */
export function scriptHashOf(redeemHex) {
  const b = hexToBytes(redeemHex);
  if (!b || !b.length) return '';
  return bytesToHex(blake2b(b, { dkLen: 32 }));
}

export function p2shAddressOf(hashHex) {
  const b = hexToBytes(hashHex);
  if (!b || b.length !== 32) return '';
  return encodeKaspaAddress(b, { version: ADDRESS_VERSION.SCRIPT_HASH });
}

/** x only key of a schnorr wallet address, or ''. */
export function xonlyOfAddress(address) {
  try {
    const d = decodeKaspaAddress(String(address || '').trim());
    if (d.version !== ADDRESS_VERSION.PUBKEY || d.payload.length !== 32) return '';
    return bytesToHex(d.payload);
  } catch {
    return '';
  }
}

export function addressOfXonly(xonlyHex) {
  const b = hexToBytes(xonlyHex);
  if (!b || b.length !== 32) return '';
  try { return encodeKaspaAddress(b); } catch { return ''; }
}

/**
 * What the visitor pasted. kind: 'address' (P2SH), 'wallet' (a wallet address, not a
 * covenant), 'hex64' (txid, covenant id or script hash: resolved by the caller), 'outpoint'
 * (txid:index), 'redeem' (a long hex script), or 'bad'.
 */
export function parseClaimInput(raw) {
  const t = String(raw || '').trim();
  if (!t) return { kind: 'empty' };
  if (/^kaspatest:/i.test(t)) return { kind: 'bad', error: 'Use a Kaspa mainnet covenant address.' };
  if (/^kaspa:/i.test(t)) {
    try {
      const d = decodeKaspaAddress(t.toLowerCase());
      if (d.version === ADDRESS_VERSION.SCRIPT_HASH) return { kind: 'address', address: t.toLowerCase(), hash: bytesToHex(d.payload) };
      return { kind: 'wallet', address: t };
    } catch {
      return { kind: 'bad', error: 'That address does not decode. Check it was copied whole.' };
    }
  }
  const h = t.replace(/^0x/i, '').toLowerCase();
  const op = h.match(/^([0-9a-f]{64}):(\d{1,10})$/);
  if (op && Number(op[2]) <= 0xffffffff) return { kind: 'outpoint', tx: op[1], index: Number(op[2]) };
  if (/^[0-9a-f]{64}$/.test(h)) return { kind: 'hex64', hex: h };
  if (/^([0-9a-f]{2}){20,}$/.test(h)) return { kind: 'redeem', redeem: h, hash: scriptHashOf(h) };
  return { kind: 'bad', error: 'Paste a covenant address (kaspa:p...), a transaction id, a covenant id, or the redeem script hex.' };
}

/** Quiet, live hint for the Claim paste field. */
export function claimInputHint(raw) {
  const p = parseClaimInput(raw);
  if (p.kind === 'empty') return 'You can also paste the redeem script hex. Covex reads the coin from its own Kaspa node.';
  if (p.kind === 'address') return 'That looks like a covenant address.';
  if (p.kind === 'wallet') return 'That is a wallet address. A covenant sits at a script address that starts with kaspa:p.';
  if (p.kind === 'hex64') return 'That looks like a transaction id or a covenant id.';
  if (p.kind === 'outpoint') return 'That looks like one output of a transaction.';
  if (p.kind === 'redeem') return 'That looks like a redeem script.';
  if (p.kind === 'bad') return p.error || 'Paste a covenant address, a transaction id, a covenant id, or the redeem script hex.';
  return '';
}


/** Every data push of a script: [{ offset, data }]. Same walk as the server. */
export function scriptPushes(redeemHex) {
  const s = hexToBytes(redeemHex) || new Uint8Array();
  const out = [];
  let i = 0;
  while (i < s.length) {
    const op = s[i];
    let len; let hdr;
    if (op >= 0x01 && op <= 0x4b) { len = op; hdr = 1; } else if (op === 0x4c) { if (i + 1 >= s.length) break; len = s[i + 1]; hdr = 2; } else if (op === 0x4d) { if (i + 2 >= s.length) break; len = s[i + 1] | (s[i + 2] << 8); hdr = 3; } else if (op === 0x4e) { if (i + 4 >= s.length) break; len = (s[i + 1] | (s[i + 2] << 8) | (s[i + 3] << 16) | (s[i + 4] << 24)) >>> 0; hdr = 5; } else { i += 1; continue; }
    const start = i + hdr; const end = start + len;
    if (end > s.length) break;
    out.push({ offset: i, data: s.slice(start, end) });
    i = end;
  }
  return out;
}

/** 32 byte pushes that are valid x only points: the keys a wallet could sign for. */
export function namedKeys(redeemHex) {
  const seen = new Set();
  const out = [];
  for (const p of scriptPushes(redeemHex)) {
    if (p.data.length !== 32) continue;
    const h = bytesToHex(p.data);
    if (seen.has(h)) continue;
    try { schnorr.utils.lift_x(BigInt(`0x${h}`)); } catch { continue; }
    seen.add(h);
    out.push({ offset: p.offset, xonly_hex: h });
  }
  return out;
}

/** Minimal script number (little endian, sign in the top bit of the last byte). */
export function scriptNum(bytes) {
  if (!bytes || !bytes.length) return 0n;
  let v = 0n;
  for (let i = bytes.length - 1; i >= 0; i -= 1) v = (v << 8n) | BigInt(i === bytes.length - 1 ? bytes[i] & 0x7f : bytes[i]);
  return bytes[bytes.length - 1] & 0x80 ? -v : v;
}

/**
 * State values of a coin: the pushes inside the state span, in field order. ints are 8 byte
 * script numbers, byte fields are raw pushes. Returns {} when the shape does not line up.
 */
export function decodeState(redeemHex, span, fields) {
  const b = hexToBytes(redeemHex);
  if (!b || !span || !Array.isArray(fields) || !fields.length) return {};
  const off = Number(span.offset); const len = Number(span.len);
  if (!Number.isFinite(off) || !Number.isFinite(len) || len <= 0 || off + len > b.length) return {};
  const pushes = scriptPushes(bytesToHex(b.slice(off, off + len)));
  if (pushes.length !== fields.length) return {};
  const out = {};
  fields.forEach((f, i) => {
    const d = pushes[i].data;
    out[f.name] = /^int$/.test(f.type) ? scriptNum(d).toString() : /^bool$/.test(f.type) ? String(d.length > 0 && d[0] !== 0) : bytesToHex(d);
  });
  return out;
}

/** Constructor values typed by the source's params -> silverc's [{kind, data}] form. */
export function ctorArgsFrom(params, values) {
  const out = [];
  for (const p of params || []) {
    const raw = values?.[p.name];
    const v = typeof raw === 'string' ? raw.trim() : raw;
    if (v === undefined || v === null || v === '') throw new Error(`${fieldLabel(p.name)} needs a value.`);
    if (p.type === 'int') {
      if (!/^-?\d+$/.test(String(v))) throw new Error(`${fieldLabel(p.name)} must be a whole number.`);
      const n = Number(v);
      if (!Number.isSafeInteger(n)) throw new Error(fieldLabel(p.name) + ' cannot be represented exactly by the compiler request.');
      out.push({ kind: 'int', value: n, data: n });
    } else if (p.type === 'bool') {
      const b = v === true || v === 'true' || v === '1';
      out.push({ kind: 'bool', value: b, data: b });
    } else {
      let hex = String(v).toLowerCase();
      if (/^kaspa:/.test(hex)) hex = xonlyOfAddress(hex);
      if (Array.isArray(v)) hex = bytesToHex(v);
      const bytes = hexToBytes(hex);
      const want = Number((p.type.match(/byte\[(\d+)\]/) || [])[1] || (p.type === 'pubkey' ? 32 : 0));
      if (!bytes || (want && bytes.length !== want)) throw new Error(`${fieldLabel(p.name)} must be ${want || 'some'} bytes of hex${want === 32 ? ' or a kaspa:q wallet address' : ''}.`);
      const arr = Array.from(bytes);
      out.push({ kind: 'bytes', value: arr, data: arr });
    }
  }
  return out;
}

/** Named constructor values from a Covex record (silverc array or name map) for a form. */
export function ctorValuesFromRecord(params, ctor) {
  const out = {};
  if (Array.isArray(ctor)) {
    (params || []).forEach((p, i) => {
      const a = ctor[i];
      if (!a) return;
      const d = a.data ?? a.value;
      out[p.name] = Array.isArray(d) ? bytesToHex(d) : String(d);
    });
  } else if (ctor && typeof ctor === 'object') {
    for (const p of params || []) {
      const d = ctor[p.name] ?? ctor[p.name.replace(/^init_/, '')];
      if (d !== undefined) out[p.name] = Array.isArray(d) ? bytesToHex(d) : String(d);
    }
  }
  return out;
}

const cap = (t) => String(t || '').replace(/^./, (c) => c.toUpperCase());
// Plain words for names from the code. Some code names carry a word the owner keeps off every
// page (t99u follow up): it reads as "script" on screen; the raw name stays only in the source.
export const FIELD_LABELS = Object.freeze({ receipt_template: 'Receipt script', receipt_template_hash: 'Receipt script hash', template_hash: 'Script hash' });
export const plainText = (t) => String(t ?? '').replace(/\btemplates\b/gi, (m) => (m[0] === 'T' ? 'Scripts' : 'scripts')).replace(/templates?/gi, (m) => (m[0] === 'T' ? 'Script' : 'script')).replace(/\s*[\u2013\u2014]\s*/g, ', ');
export const humanize = (name) => {
  let base = String(name || '').replace(/^init_/, '');
  if (FIELD_LABELS[base]) return FIELD_LABELS[base].toLowerCase();
  if (/^[A-Z][A-Z0-9_]*$/.test(base) && /[A-Z]{2}/.test(base)) base = base.toLowerCase();
  base = base.replace(/([a-z0-9])([A-Z])/g, (m, x, y) => `${x}_${y.toLowerCase()}`).replace(/^([A-Z])(?=[a-z])/, (c) => c.toLowerCase());
  return plainText(humanName(base).replace(/\bpk\b/gi, 'key').replace(/\bbps\b/gi, 'basis points').replace(/\s+/g, ' ').trim());
};
/** A field label for the page: plain words, first letter capital. */
export const fieldLabel = (name) => { const base = String(name || '').replace(/^init_/, ''); return FIELD_LABELS[base] || cap(humanize(name)); };
export const middle = (s, a = 10, b = 6) => { const t = String(s || ''); return t.length > a + b + 3 ? `${t.slice(0, a)}...${t.slice(-b)}` : t; };
export const kasOf = (sompi) => {
  const n = uint64(sompi);
  if (n === null) return 'Unknown';
  return exactKasFromSompi(n).replace(/\.?0+$/, '') + ' KAS';
};
export const noDashText = (t) => plainText(t || '');

// Casts in the code, such as byte[32](byte[](joiner)), read as the value inside them.
const CAST = /\b(?:byte\[\d*\]|bytes\d*|int|bool|pubkey|sig|datasig)\(\s*([^()]*?)\s*\)/g;
// A name from the code: snake_case, camelCase with a capital inside, or a CONSTANT.
const CODE_NAME = /\b(?:[A-Za-z][A-Za-z0-9]*_[A-Za-z0-9_]*[A-Za-z0-9]|[a-z]+[0-9]*[A-Z][A-Za-z0-9]*|[A-Z][A-Z0-9]*_[A-Z0-9_]+)\b/g;

/**
 * Text for the page with the names from the code read as words: join_deadline reads as
 * join deadline, x_pk as X player key, FEE_CAP as fee cap. `names` adds single word
 * constants (UNIT) from the spec. Addresses and hex never match (no underscore, no capitals).
 */
export function readableText(t, names = []) {
  let s = String(t ?? '');
  for (let k = 0; k < 4 && CAST.test(s); k += 1) { CAST.lastIndex = 0; s = s.replace(CAST, '$1'); }
  CAST.lastIndex = 0;
  s = s.replace(CODE_NAME, (m) => (/^kaspa/i.test(m) ? m : humanize(m)));
  const consts = (names || []).filter((n) => /^[A-Z][A-Z0-9]+$/.test(n) && n.length > 1);
  for (const n of consts) s = s.replace(new RegExp(`\\b${n}\\b`, 'g'), humanize(n));
  return plainText(s);
}

/** Plain words for a value type from the code. */
export function typeLabel(t) {
  const s = String((t && typeof t === 'object' ? t.kind : t) || '');
  if (s === 'int') return 'whole number';
  if (s === 'bool') return 'yes or no';
  if (s === 'pubkey') return 'key';
  if (s === 'sig') return 'signature';
  const n = (s.match(/^byte\[(\d+)\]$/) || [])[1];
  if (n) return `${n} bytes`;
  if (/^byte\[\]$|^bytes$/.test(s)) return 'bytes';
  return humanize(s);
}

/** Input control for one entry argument, from its SilverScript type and name. */
export function argControl(p) {
  const t = String(p.type || '');
  if (t === 'sig') return { control: 'sig' };
  if (t === 'int') return { control: 'int' };
  if (t === 'bool') return { control: 'bool' };
  if (t === 'pubkey' || (t === 'byte[32]' && /(_pk|key|owner|heir|to|winner|player)$/i.test(p.name))) return { control: 'key' };
  if (t === 'byte') return { control: 'hex', bytes: 1 };
  const n = Number((t.match(/byte\[(\d+)\]/) || [])[1] || 0);
  return { control: 'hex', bytes: n };
}

/**
 * The site model of a claimed covenant: readouts from constructor and state values, actions
 * from the entries, each with its controls. Labels and hidden actions come from the claimer's
 * saved site settings. Nothing is invented: every action is an entry of the source.
 */
export function siteModel({ spec, claim, state }) {
  const site = claim?.site || {};
  const hidden = new Set(site.hidden_entries || []);
  const eLabels = site.entry_labels || {};
  const rLabels = site.readout_labels || {};
  const keys = new Map((claim?.named_keys || []).map((k) => [k.xonly_hex, k]));
  const names = (spec?.constants || []).map((c) => c.name);
  const rd = (t) => readableText(t || '', names);
  const readouts = [];
  for (const f of spec?.fields || []) {
    const v = state?.[f.name];
    if (v === undefined) continue;
    readouts.push({ name: f.name, label: plainText(rLabels[f.name] || fieldLabel(f.name)), type: f.type, value: v, isKey: isHex64(v) && keys.has(v), custom: !!rLabels[f.name], note: rd(f.note) });
  }
  const actions = (spec?.entries || []).map((e) => ({
    name: e.name,
    label: plainText(eLabels[e.name] || fieldLabel(e.name)),
    hidden: hidden.has(e.name),
    who: rd(e.who),
    keyless: !!e.keyless,
    signerKeys: (e.signer_keys || []).map((k) => ({ field: k, xonly: state?.[k] || '' })),
    when: (e.when || []).map(rd),
    effect: (e.effect || []).map(rd),
    continues: !!e.continues,
    ends: !!e.ends,
    stateUpdates: (e.state_updates || []).filter((u) => !u.template).map((u) => ({ index: u.index, changed: u.changed || [] })),
    timeLocks: (e.requires || []).filter((r) => r.kind === 'timelock' && r.value !== undefined).map((r) => ({ value: String(r.value), strict: !!r.strict, age: !!r.age })),
    pays: (e.requires || []).filter((r) => r.kind === 'pays').map((r) => ({ index: r.index, key: r.key })),
    floors: (e.requires || []).filter((r) => ['amount', 'compare'].includes(r.kind) && /output \d+('s value| carries)/.test(String(r.text)) && /at least/.test(String(r.text))).map((r) => r.text),
    args: (e.params || []).map((p) => ({ ...p, ...argControl(p) })),
  }));
  return { readouts, actions };
}
