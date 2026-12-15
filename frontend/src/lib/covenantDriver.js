// The driver for every covenant, and for many of them on one site.
//
// A record is one covenant id with its redeem, ABI, state layout, layout hash,
// and whether a spend of those exact redeem bytes was engine-tested. A site is
// a list of records plus one presentation. Kaspa has no shared contract that
// holds them all: each record is its own coin, read on its own, with one
// writer at a time.
//
// This module reads, decodes, and builds. It does not sign, it does not
// broadcast, and it never invents a transaction id. The wallet request is the
// existing handNextOutput. There is no second signer here.

import { blake2b } from '@noble/hashes/blake2b';
import { normalizeScriptHex } from './kaspaScript.js';
import { decodeStatePrefix } from './decodeStatePrefix.js';
import { buildNextOutput } from './nextOutput.js';
import { handNextOutput } from './handNextOutput.js';
import { scriptMassReading } from './scriptMass.js';
import { TESTED_STATE_REDEEM_HEX } from './genesisCovenant.js';

export const DRIVER_STORE_KEY = 'covex.driver.v1';
export const DRIVER_EXPORT_KIND = 'covex-sites';
export const PRESENTATIONS = Object.freeze(['terminal', 'fields', 'board', 'bars', 'lobby']);
export const LAYOUT_TYPES = Object.freeze(['int', 'bool', 'bytes', 'cells', 'pools']);
export const ARG_TYPES = Object.freeze(['int', 'bool', 'bytes', 'pubkey', 'sig', 'string']);

export const BROADCAST_BINDING_REFUSAL = 'This transaction carries a covenant binding. The Covex broadcast relay drops that binding, so this page does not send it.';
export const COIN_MOVED_REFUSAL = 'This coin moved since the next output was built. Read it again and rebuild.';
export const NO_GATE_NOTE = 'This script declares no status gate, so every entrypoint is listed. Kaspa still refuses a spend the script does not allow.';

const OPEN = 0x6b;
const CLOSE = 0x6c;
const MAX_RECORDS = 200;
const MAX_REDEEM_HEX = 2 * 10000;
// Keys that would change what the page does. An import that sets one is refused.
const UNSAFE_KEYS = ['extra_inputs', 'extraInputs', 'signed', 'pageSigned', 'privateKey', 'provider', 'transactionId', 'submit', 'broadcast', 'sendsKas'];

const FLAGS = Object.freeze({
  signed: false,
  pageSigned: false,
  transactionId: '',
  sendsKas: false,
  submit: false,
  broadcast: false,
});

function hexOf(bytes) {
  let out = '';
  for (let i = 0; i < bytes.length; i += 1) out += bytes[i].toString(16).padStart(2, '0');
  return out;
}

function bytesOf(hex) {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i += 1) out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

function evenHex(raw) {
  const hex = normalizeScriptHex(raw);
  if (!hex || hex.length % 2 !== 0 || !/^[0-9a-f]+$/.test(hex)) return '';
  return hex;
}

function hexId(raw) {
  const id = String(raw ?? '').trim().toLowerCase();
  return /^[0-9a-f]{64}$/.test(id) ? id : '';
}

function cleanName(raw, fallback = '') {
  const text = String(raw ?? '').trim().replace(/\s+/g, ' ');
  return text ? text.slice(0, 80) : fallback;
}

function hasUnsafeKey(value) {
  if (!value || typeof value !== 'object') return '';
  for (const key of UNSAFE_KEYS) {
    const v = value[key];
    if (v === undefined || v === null || v === false || v === '' || v === 0) continue;
    return key;
  }
  return '';
}

/** Canonical text of a layout. Its blake2b-256 is the layout hash. */
export function layoutText(layout) {
  return (Array.isArray(layout) ? layout : [])
    .map((f) => `${f.name}:${f.offset}:${f.size}:${f.type}`)
    .join(',');
}

export function layoutHash(layout) {
  return hexOf(blake2b(new TextEncoder().encode(layoutText(layout)), { dkLen: 32 }));
}

/** Push elements between 0x6b and 0x6c, with the offset of each data run inside the state slice. */
export function stateElements(redeemHex) {
  const hex = evenHex(redeemHex);
  if (!hex) return null;
  const bytes = bytesOf(hex);
  if (bytes[0] !== OPEN) return null;
  const elements = [];
  let at = 1;
  while (at < bytes.length && bytes[at] !== CLOSE) {
    const size = bytes[at];
    if (size < 1 || size > 75 || at + 1 + size >= bytes.length) return null;
    elements.push({ offset: at, size });
    at += 1 + size;
  }
  if (bytes[at] !== CLOSE) return null;
  return { elements, stateBytes: at - 1 };
}

function layoutTypeFor(kind, name, size) {
  const k = String(kind || '').toLowerCase();
  const n = String(name || '').toLowerCase();
  if (k === 'int' && size === 8) return 'int';
  if (k === 'bool' && size === 1) return 'bool';
  // The layout says cells or pools only when the script names the field so.
  if (n === 'cells' || n === 'board' || n === 'squares') return 'cells';
  if ((n === 'pools' || n === 'pool_totals') && size % 8 === 0) return 'pools';
  return 'bytes';
}

function argType(kind) {
  const k = String(kind || '').toLowerCase();
  if (k === 'int' || k === 'integer') return 'int';
  if (k === 'bool') return 'bool';
  if (k === 'pubkey') return 'pubkey';
  if (k === 'sig' || k === 'signature') return 'sig';
  if (k === 'string') return 'string';
  return 'bytes';
}

/** The portable artifact silverc 1548bbdd442ae3bc writes: { contracts: { Name: { runtime_state, entries, compiled } } }. */
function portableContract(abi) {
  if (!abi || typeof abi !== 'object') return null;
  const list = abi.contracts;
  if (Array.isArray(list)) return list[0] || null;
  if (list && typeof list === 'object') return Object.values(list)[0] || null;
  if (abi.entries && abi.runtime_state) return abi;
  return null;
}

/**
 * ABI and layout from one compile. The layout is matched to the bytes between
 * 0x6b and 0x6c. A field list that does not match those bytes is not a layout.
 */
export function recordFromCompile({ result, covenantId = '', label = '' } = {}) {
  const redeem = evenHex(result?.script_hex);
  if (!redeem) return { ok: false, reason: 'There is no compiled redeem script to keep. This page does not send KAS.' };
  const contract = portableContract(result?.abi);
  const entries = contract?.entries && typeof contract.entries === 'object' ? contract.entries : {};
  const abi = Object.entries(entries).map(([name, entry]) => ({
    name,
    tag: String(entry?.dispatch_tag || ''),
    args: (Array.isArray(entry?.params) ? entry.params : []).map((p) => ({ name: String(p?.name || ''), type: argType(p?.type?.kind) })),
  }));
  const fields = Array.isArray(contract?.runtime_state?.fields) ? contract.runtime_state.fields : [];
  const walked = stateElements(redeem);
  let layout = [];
  let layoutNote = 'This script has no state prefix. It stays a terminal.';
  if (walked && fields.length && fields.length === walked.elements.length) {
    layout = walked.elements.map((el, i) => ({
      name: cleanName(fields[i]?.name, `field${i}`),
      // Data offset inside the state slice (each run follows its push length).
      offset: el.offset,
      size: el.size,
      type: layoutTypeFor(fields[i]?.type?.kind, fields[i]?.name, el.size),
    }));
    layoutNote = `The layout names ${layout.length} ${layout.length === 1 ? 'field' : 'fields'} in ${walked.stateBytes} state bytes.`;
  } else if (walked && walked.elements.length) {
    layoutNote = 'The compiler field list does not match the state bytes. The state stays hex.';
  }
  const made = normalizeRecord({ covenantId, redeemHex: redeem, abi, layout, label: label || contract?.source_path || result?.contract_name || '' });
  if (!made.ok) return made;
  return { ...made, layoutNote };
}

/** Validate one record. engineTested is decided here, never taken from the input. */
export function normalizeRecord(raw) {
  if (!raw || typeof raw !== 'object') return { ok: false, reason: 'A record is an object.' };
  const unsafe = hasUnsafeKey(raw);
  if (unsafe) return { ok: false, reason: `A record does not carry ${unsafe}. This page does not sign and does not send KAS.` };
  const rawId = String(raw.covenantId ?? '').trim();
  const covenantId = rawId === '' ? '' : hexId(rawId);
  if (rawId !== '' && !covenantId) return { ok: false, reason: 'A covenant id is 64 hex characters.' };
  const redeemHex = evenHex(raw.redeemHex);
  if (!redeemHex) return { ok: false, reason: 'The redeem script is an even number of hex bytes.' };
  if (redeemHex.length > MAX_REDEEM_HEX) return { ok: false, reason: 'This redeem is past the size this page stores.' };
  const abi = [];
  for (const entry of Array.isArray(raw.abi) ? raw.abi : []) {
    const name = cleanName(entry?.name);
    if (!name || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) return { ok: false, reason: 'An entrypoint name is letters, digits, and underscores.' };
    const args = [];
    for (const a of Array.isArray(entry?.args) ? entry.args : []) {
      const type = String(a?.type || '');
      if (!ARG_TYPES.includes(type)) return { ok: false, reason: `Entrypoint ${name} names a type this page does not know.` };
      args.push({ name: cleanName(a?.name, `arg${args.length}`), type });
    }
    const when = Array.isArray(entry?.when)
      ? entry.when.filter((w) => w && typeof w.field === 'string').map((w) => ({ field: w.field, equals: String(w.equals ?? '') }))
      : [];
    abi.push({ name, tag: /^[0-9a-f]{0,16}$/.test(String(entry?.tag || '')) ? String(entry?.tag || '') : '', args, when });
  }
  const walked = stateElements(redeemHex);
  const layout = [];
  for (const f of Array.isArray(raw.layout) ? raw.layout : []) {
    const type = String(f?.type || '');
    const offset = Number(f?.offset);
    const size = Number(f?.size);
    if (!LAYOUT_TYPES.includes(type) || !Number.isInteger(offset) || !Number.isInteger(size) || offset < 1 || size < 1) {
      return { ok: false, reason: 'A layout field has a name, an offset, a size, and a known type.' };
    }
    layout.push({ name: cleanName(f?.name, `field${layout.length}`), offset, size, type });
  }
  if (layout.length) {
    if (!walked) return { ok: false, reason: 'This redeem has no state prefix, so it has no layout.' };
    const ok = layout.length === walked.elements.length && layout.every((f, i) => (
      f.offset === walked.elements[i].offset && f.size === walked.elements[i].size
      && (f.type !== 'int' || f.size === 8) && (f.type !== 'bool' || f.size === 1) && (f.type !== 'pools' || f.size % 8 === 0)
    ));
    if (!ok) return { ok: false, reason: 'The layout does not match the bytes between 0x6b and 0x6c.' };
  }
  const hash = layoutHash(layout);
  if (raw.layoutHash && String(raw.layoutHash).toLowerCase() !== hash) {
    return { ok: false, reason: 'The layout hash does not match this layout.' };
  }
  return {
    ok: true,
    record: {
      covenantId,
      redeemHex,
      abi,
      layout,
      layoutHash: hash,
      // Only a spend of these exact bytes that a local engine accepted counts.
      engineTested: redeemHex === TESTED_STATE_REDEEM_HEX,
      label: cleanName(raw.label, covenantId ? `${covenantId.slice(0, 10)}…` : 'Not funded'),
    },
  };
}

/** The presentation a record actually gets. A board needs cells. Bars need pools. */
export function presentationFor(site, record) {
  const want = PRESENTATIONS.includes(site?.presentation) ? site.presentation : 'terminal';
  const types = new Set((record?.layout || []).map((f) => f.type));
  if (want === 'board') return types.has('cells') ? 'board' : 'terminal';
  if (want === 'bars') return types.has('pools') ? 'bars' : 'terminal';
  if (want === 'fields') return record?.abi?.length ? 'fields' : 'terminal';
  return want === 'lobby' ? 'terminal' : want;
}

export function presentationsAllowed(site) {
  const types = new Set();
  for (const r of site?.records || []) for (const f of r.layout || []) types.add(f.type);
  return PRESENTATIONS.filter((p) => (p === 'board' ? types.has('cells') : p === 'bars' ? types.has('pools') : true));
}

export function normalizeSite(raw) {
  if (!raw || typeof raw !== 'object') return { ok: false, reason: 'An interface is an object.' };
  const unsafe = hasUnsafeKey(raw);
  if (unsafe) return { ok: false, reason: `An interface does not carry ${unsafe}.` };
  const list = Array.isArray(raw.records) ? raw.records : [];
  if (list.length > MAX_RECORDS) return { ok: false, reason: `An interface holds at most ${MAX_RECORDS} records on this device.` };
  const records = [];
  const seen = new Set();
  for (const r of list) {
    const made = normalizeRecord(r);
    if (!made.ok) return made;
    const key = made.record.covenantId || `redeem:${made.record.redeemHex}`;
    if (seen.has(key)) return { ok: false, reason: 'The same covenant id is in Covex twice.' };
    seen.add(key);
    records.push(made.record);
  }
  const presentation = PRESENTATIONS.includes(raw.presentation) ? raw.presentation : 'terminal';
  const site = { name: cleanName(raw.name, 'My covenants'), presentation, records };
  if (!presentationsAllowed(site).includes(presentation)) site.presentation = 'terminal';
  return { ok: true, site };
}

export function emptyStore() {
  return { kind: DRIVER_EXPORT_KIND, version: 1, sites: [{ name: 'My covenants', presentation: 'terminal', records: [] }] };
}

export function normalizeStore(raw) {
  if (!raw || typeof raw !== 'object' || raw.kind !== DRIVER_EXPORT_KIND || raw.version !== 1 || !Array.isArray(raw.sites)) {
    return { ok: false, reason: 'This file is not a Covex interface export.' };
  }
  const sites = [];
  for (const s of raw.sites.slice(0, 20)) {
    const made = normalizeSite(s);
    if (!made.ok) return made;
    sites.push(made.site);
  }
  if (!sites.length) sites.push(emptyStore().sites[0]);
  return { ok: true, store: { kind: DRIVER_EXPORT_KIND, version: 1, sites } };
}

export function exportStore(store) {
  const made = normalizeStore(store);
  if (!made.ok) throw new Error(made.reason);
  return `${JSON.stringify({ ...made.store, exportedAt: new Date().toISOString() }, null, 2)}\n`;
}

export function importStore(text) {
  let parsed;
  try {
    parsed = JSON.parse(String(text || ''));
  } catch {
    return { ok: false, reason: 'This file is not JSON.' };
  }
  return normalizeStore(parsed);
}

export function loadStore(storage = globalThis.localStorage) {
  try {
    const text = storage?.getItem?.(DRIVER_STORE_KEY);
    if (!text) return emptyStore();
    const made = importStore(text);
    return made.ok ? made.store : emptyStore();
  } catch {
    return emptyStore();
  }
}

export function saveStore(store, storage = globalThis.localStorage) {
  const made = normalizeStore(store);
  if (!made.ok) return made;
  try {
    storage.setItem(DRIVER_STORE_KEY, JSON.stringify(made.store));
    return { ok: true, store: made.store };
  } catch {
    return { ok: false, reason: 'This browser did not keep the record. Export the JSON so a copy exists.' };
  }
}

function i64(chunk) {
  let v = 0n;
  for (let i = 0; i < 8; i += 1) v |= BigInt(chunk[i]) << BigInt(i * 8);
  if (v >= 0x8000000000000000n) v -= 0x10000000000000000n;
  return v.toString(10);
}

function u64(chunk) {
  let v = 0n;
  for (let i = 0; i < 8; i += 1) v |= BigInt(chunk[i]) << BigInt(i * 8);
  return v.toString(10);
}

/**
 * Decode a revealed script through the record's layout. `source` labels every
 * value: on-chain for a live read, metadata for bytes that only sit in the record.
 */
export function decodeRecordState(record, revealedHex, source = 'on-chain') {
  const hex = evenHex(revealedHex || record?.redeemHex);
  const prefix = decodeStatePrefix({ redeemHex: hex });
  if (!prefix.decoded) return { decoded: false, reason: prefix.reason, stateHex: '', values: [], source };
  const state = bytesOf(prefix.stateHex);
  const layout = record?.layout || [];
  if (!layout.length) {
    return { decoded: true, layout: false, stateHex: prefix.stateHex, values: [], source, reason: 'This record has no layout. The state stays hex.' };
  }
  const walked = stateElements(hex);
  const matches = walked && walked.elements.length === layout.length
    && layout.every((f, i) => f.offset === walked.elements[i].offset && f.size === walked.elements[i].size);
  if (!matches || layoutHash(layout) !== record.layoutHash) {
    return { decoded: true, layout: false, stateHex: prefix.stateHex, values: [], source, reason: 'This coin uses a different layout than the record. The state stays hex.' };
  }
  const values = layout.map((f) => {
    // The state slice starts after 0x6b, so a data run sits at f.offset in it.
    const chunk = state.slice(f.offset, f.offset + f.size);
    let text;
    let cells = null;
    let pools = null;
    if (f.type === 'int') text = i64(chunk);
    else if (f.type === 'bool') text = chunk[0] ? 'true' : 'false';
    else if (f.type === 'cells') { cells = Array.from(chunk); text = hexOf(chunk); }
    else if (f.type === 'pools') {
      pools = [];
      for (let i = 0; i + 8 <= chunk.length; i += 8) pools.push(u64(chunk.slice(i, i + 8)));
      text = pools.join(' ');
    } else text = hexOf(chunk);
    return { name: f.name, type: f.type, text, hex: hexOf(chunk), cells, pools, source };
  });
  return { decoded: true, layout: true, stateHex: prefix.stateHex, values, source, reason: `Decoded with layout ${record.layoutHash.slice(0, 16)}.` };
}

/** Entrypoints the decoded state allows. A record with no gate lists them all, and says so. */
export function allowedEntrypoints(record, decoded) {
  const abi = record?.abi || [];
  const gated = abi.some((e) => e.when?.length);
  if (!gated) return { entries: abi, gated: false, note: NO_GATE_NOTE };
  if (!decoded?.layout) return { entries: [], gated: true, note: 'Read the coin first. The open entrypoints depend on its state.' };
  const byName = new Map(decoded.values.map((v) => [v.name, v.text]));
  const entries = abi.filter((e) => !e.when?.length || e.when.every((w) => byName.get(w.field) === w.equals));
  return { entries, gated: true, note: entries.length ? 'Only the entrypoints this state allows are listed.' : 'This state allows no entrypoint.' };
}

function le64(text) {
  const t = String(text ?? '').trim();
  if (!/^-?\d+$/.test(t)) return null;
  let v = BigInt(t);
  if (v < -0x8000000000000000n || v > 0x7fffffffffffffffn) return null;
  if (v < 0n) v += 0x10000000000000000n;
  const out = new Uint8Array(8);
  for (let i = 0; i < 8; i += 1) { out[i] = Number(v & 0xffn); v >>= 8n; }
  return out;
}

/** Check one typed argument. Returns its bytes as hex, or an error. */
export function encodeArg(type, raw) {
  const text = String(raw ?? '').trim();
  if (type === 'int') {
    const b = le64(text);
    return b ? { ok: true, hex: hexOf(b) } : { ok: false, reason: 'An int is a whole number.' };
  }
  if (type === 'bool') {
    if (text === 'true' || text === '1') return { ok: true, hex: '01' };
    if (text === 'false' || text === '0') return { ok: true, hex: '' };
    return { ok: false, reason: 'A bool is true or false.' };
  }
  if (type === 'pubkey') return /^[0-9a-fA-F]{64}$/.test(text) ? { ok: true, hex: text.toLowerCase() } : { ok: false, reason: 'A pubkey is 32 bytes of hex.' };
  if (type === 'sig') return { ok: false, reason: 'The wallet supplies a signature. This page does not.' };
  if (type === 'string') return { ok: true, hex: hexOf(new TextEncoder().encode(text)) };
  const hex = evenHex(text);
  return hex || text === '' ? { ok: true, hex } : { ok: false, reason: 'Bytes are even hex.' };
}

/** New state bytes: the same slice with each named field replaced. Push lengths stay. */
export function nextStateHex(record, decoded, edits) {
  if (!decoded?.layout) return { ok: false, reason: 'The state has no layout, so the next state is typed as hex.' };
  const state = bytesOf(decoded.stateHex);
  for (const f of record.layout) {
    if (!(f.name in (edits || {}))) continue;
    const raw = edits[f.name];
    let chunk;
    if (f.type === 'int') chunk = le64(raw);
    else if (f.type === 'bool') chunk = String(raw).trim() === 'true' ? Uint8Array.of(1) : String(raw).trim() === 'false' ? Uint8Array.of(0) : null;
    else if (f.type === 'pools') {
      const parts = String(raw).trim().split(/\s+/);
      const out = new Uint8Array(f.size);
      if (parts.length !== f.size / 8) chunk = null;
      else {
        chunk = out;
        for (let i = 0; i < parts.length; i += 1) {
          if (!/^\d+$/.test(parts[i])) { chunk = null; break; }
          let v = BigInt(parts[i]);
          if (v > 0xffffffffffffffffn) { chunk = null; break; }
          for (let j = 0; j < 8; j += 1) { out[i * 8 + j] = Number(v & 0xffn); v >>= 8n; }
        }
      }
    } else {
      const hex = evenHex(raw);
      chunk = hex && hex.length === f.size * 2 ? bytesOf(hex) : null;
    }
    if (!chunk || chunk.length !== f.size) return { ok: false, reason: `Field ${f.name} does not fit ${f.size} bytes of ${f.type}.` };
    state.set(chunk, f.offset);
  }
  return { ok: true, hex: hexOf(state) };
}

/** The read that a plan was built from must still be the coin. */
export function planMatchesCoin(plan, coin) {
  const input = plan?.transaction?.inputs?.[0];
  if (!input || !coin?.live || !coin.utxo) return { ok: false, reason: COIN_MOVED_REFUSAL };
  const same = String(input.previousOutpoint?.transactionId || '') === String(coin.utxo.txid || '')
    && Number(input.previousOutpoint?.index) === Number(coin.utxo.index)
    && String(input.utxo?.amount || '') === String(coin.utxo.amountSompi || '')
    && String(input.utxo?.scriptPublicKey?.scriptPublicKey || '') === String(coin.utxo.scriptHex || '');
  return same ? { ok: true, reason: '' } : { ok: false, reason: COIN_MOVED_REFUSAL };
}

/**
 * Build the unsigned successor for one record and one live coin, then package
 * it with handNextOutput. Nothing here signs or sends.
 */
export function driveRecord({ record, coin, nextHex, feeSompi }) {
  if (!record || !coin?.live) {
    return { plan: null, handoff: null, reason: 'This coin is not live. Read it first. This page does not send KAS.', ...FLAGS };
  }
  if (record.covenantId && coin.covenantId && record.covenantId !== coin.covenantId) {
    return { plan: null, handoff: null, reason: 'The coin names a different covenant id than this record.', ...FLAGS };
  }
  const plan = buildNextOutput({
    live: true,
    covenantId: coin.covenantId,
    txid: coin.utxo.txid,
    index: coin.utxo.index,
    amountSompi: coin.amountSompi,
    lockHex: coin.utxo.scriptHex,
    redeemHex: coin.revealedScript,
    nextStateHex: nextHex,
    feeSompi,
  });
  if (!plan.built) return { plan, handoff: null, reason: plan.reason, ...FLAGS };
  const fresh = planMatchesCoin(plan, coin);
  if (!fresh.ok) return { plan: null, handoff: null, reason: fresh.reason, ...FLAGS };
  const handoff = handNextOutput(plan);
  return { plan, handoff, reason: handoff.reason, ...FLAGS };
}

/**
 * Where a handed transaction could be broadcast. No path on this site keeps a
 * covenant binding today, so a bound transaction is refused before any request.
 */
export function broadcastRoute(handoff) {
  let bound = false;
  try {
    const tx = JSON.parse(handoff?.request?.txJsonString || 'null');
    bound = Array.isArray(tx?.outputs) && tx.outputs.some((o) => o && o.covenant);
  } catch {
    bound = false;
  }
  return {
    ok: false,
    reason: bound ? BROADCAST_BINDING_REFUSAL : 'There is no signed transaction to broadcast. The node has not answered.',
    ...FLAGS,
  };
}

/** Mass of a record's redeem, shown before anyone pays. */
export function recordMass(record) {
  return scriptMassReading({ redeemHex: record?.redeemHex || '' });
}
