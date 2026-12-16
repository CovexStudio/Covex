// workbench.js (creator platform). Pure helpers for the Studio publish workbench: constructor
// values from a contract signature, compile facts, a root funding plan, and the record the
// server stores. Knows no game; everything comes from the creator's own source.
import { normalizeRule } from './keeper.js';
import { normalizeAttesters } from './attest.js';
import { hexToBytes, bytesToHex, p2shSpkHex, encodeCvx1 } from './codec.js';
import { p2shAddressOf } from '../claim/claimModel.js';
import { encodeValue, shapeOf } from '../ctorValues.js';

/** The constructor parameters named in `contract Name(type a, type b)`. */
export function ctorParams(source) {
  const m = String(source || '').match(/\bcontract\s+([A-Za-z_]\w*)\s*\(([^)]*)\)/);
  if (!m) return { contract: '', params: [] };
  const params = m[2].split(',').map((x) => x.trim()).filter(Boolean).map((x) => {
    const parts = x.split(/\s+/);
    const name = parts.pop();
    const type = parts.join(' ');
    return { name, type };
  });
  return { contract: m[1], params };
}

export function byteLen(type) {
  const t = String(type).replace(/\s+/g, '');
  const n = t.match(/^byte\[(\d+)\]$/);
  if (n) return Number(n[1]);
  if (t === 'pubkey') return 32;
  return null;
}

/** One typed value to silverc's constructor form. Throws a plain sentence on bad input.
 * buildform G1: every type goes through the shared encoder (ctorValues.js), so temporal and byte
 *  are numbers (no longer read as hex), string is text, and lists and structs are real lists and
 *  objects. A param may carry its `shape` resolved against its own source (structs, constants). */
export function ctorArg(param, raw) {
  const shape = param.shape || shapeOf(param.type);
  const r = encodeValue(shape, raw, { path: param.name });
  if (r.error) throw new Error(`${r.error}.`);
  return r.arg;
}

/** Facts from POST /compile for one contract. */
export function compileFacts(body) {
  if (body?.success !== true) throw new Error(String(body?.compiler_message || body?.error || 'The source did not compile.').replace(/^COMPILE_FAILED_DIAG:/, ''));
  const name = body.contract_name || body.contract;
  const c = body.abi?.contracts?.[name] || {};
  const span = c.compiled?.state_span || { offset: 0, len: 0 };
  const script = String(body.script_hex || '').toLowerCase();
  return {
    contract: name,
    scriptHex: script,
    size: script.length / 2,
    spk: p2shSpkHex(hexToBytes(script)),
    address: p2shAddressOf(p2shSpkHex(hexToBytes(script)).slice(4, 68)),
    stateOffset: Number(span.offset || 0),
    stateLen: Number(span.len || 0),
    stateHex: script.slice(Number(span.offset || 0) * 2, (Number(span.offset || 0) + Number(span.len || 0)) * 2),
    entries: Object.keys(c.entries || {}).length ? Object.keys(c.entries) : (body.entries || []).map((e) => e.name),
    fields: (c.runtime_state?.fields || []).map((f) => ({ name: f.name, type: f.type })),
    entryAbi: c.entries || {},
  };
}

/** The plan that funds a root coin: a genesis output at the compiled script, named in CVX1. */
export function rootPlan(facts, contractIndex, sompi) {
  const v = BigInt(sompi);
  if (v < 20_000_000n) throw new Error('A root coin holds at least 0.2 KAS.');
  return {
    tx_version: 1,
    entry: 'fund a root coin',
    inputs: [],
    outputs: [{ script_public_key_hex: facts.spk, value_sompi: v.toString(), covenant: { genesis: true } }],
    payload_hex: encodeCvx1([{ output: 0, contract: contractIndex, stateHex: facts.stateHex }]),
  };
}

export function kasToSompi(text) {
  const t = String(text || '').trim();
  if (!/^[0-9]{1,9}(\.[0-9]{1,8})?$/.test(t)) throw new Error('Write an amount like 1.5');
  const [w, f = ''] = t.split('.');
  return BigInt(w) * 100000000n + BigInt((f + '00000000').slice(0, 8));
}

/** The contract name of a plain script fee vault choice, or '' for a covenant id. */
export function plainVaultName(v) {
  const s = String(v || '');
  return s.startsWith('contract:') ? s.slice(9).trim() : '';
}

/** A constructor value as lower hex when it is bytes (hex text, byte list or {value}), else ''. */
export function argHex(a) {
  const v = a && typeof a === 'object' && !Array.isArray(a) ? (a.value ?? a.data) : a;
  if (Array.isArray(v)) return v.every((x) => Number.isInteger(x) && x >= 0 && x < 256) ? v.map((x) => x.toString(16).padStart(2, '0')).join('') : '';
  if (typeof v === 'string') { const h = v.trim().toLowerCase().replace(/^0x/, ''); return /^[0-9a-f]*$/.test(h) && h.length % 2 === 0 ? h : ''; }
  return '';
}

/** The value Studio keeps for a record's fee vault (covenant id, or contract:Name). */
export function feeVaultChoice(fv) {
  if (!fv || typeof fv !== 'object') return '';
  if (fv.covenant_id) return fv.covenant_id;
  return fv.contract ? 'contract:' + fv.contract : '';
}

/** The record the server normalizes, from the workbench state. */
export function buildRecord({ name, summary, contracts, roots, kind, feeVault, steps, attesters, ui, cover, card }) {
  // every deployed event joins the one list, so there is no listed switch. The UI and
  // site manifest (entry, sizes, hashes) and the optional card image are part of the one signature.
  const rec = {
    name: String(name || '').trim(),
    summary: String(summary || '').trim(),
    listed: true,
    contracts: contracts.map((c) => ({ name: c.name.trim(), source: c.source, ctor_args: c.ctorArgs || [], ...(c.companionOf ? { companion_of: c.companionOf } : {}) })),
    roots: roots.map((r) => ({ contract: r.contract, txid: r.txid, index: Number(r.index), covenant_id: r.covenant_id || '', ...(r.state_hex ? { state_hex: r.state_hex } : {}) })),
  };
  if (feeVault) {
    // a plain script vault is named by its contract ("contract:Name"). It has no
    // covenant id and needs no coin of its own; the server compiles it and Details shows its address.
    const plain = plainVaultName(feeVault);
    if (plain) {
      const c = rec.contracts.find((x) => x.name === plain && !x.companion_of);
      if (c) rec.fee_vault = { contract: c.name, covenant_id: '' };
    } else {
      const r = roots.find((x) => x.covenant_id === feeVault);
      if (r) rec.fee_vault = { contract: r.contract, covenant_id: r.covenant_id };
    }
  }
  if (ui) rec.ui = ui;
  if (cover) rec.cover = { sha256: cover.sha256, type: cover.type, size: cover.size };
  // /t61u: the creator's card design, signed with the rest (platform.rs normalize_card).
  if (card && typeof card === 'object') rec.card = card;
  if (Array.isArray(steps) && steps.length) rec.steps = steps;
  if (Array.isArray(attesters) && attesters.length) rec.attesters = normalizeAttesters(attesters);
  if (kind && kind.enabled) {
    rec.kind = {
      slug: String(kind.slug || '').trim(),
      title: String(kind.title || '').trim(),
      instance: kind.instance,
      action: String(kind.action || '').trim(),
      fields: (kind.fields || []).filter((f) => f.key).map((f) => ({ key: f.key.trim(), label: String(f.label || '').trim(), from: f.from, format: f.format, ...(f.format === 'enum' ? { enum: parseEnum(f.enumText) } : {}) })),
      ...(kind.phaseField ? { phases: { field: kind.phaseField, open: ints(kind.open), live: ints(kind.live), done: ints(kind.done) } } : {}),
    };
  }
  return rec;
}

export function ints(text) {
  return String(text || '').split(/[\s,]+/).filter(Boolean).map(Number).filter(Number.isInteger);
}

export function parseEnum(text) {
  const out = {};
  for (const line of String(text || '').split(/[\n,]+/)) {
    const m = line.match(/^\s*(-?\d+)\s*[:=]\s*(.+?)\s*$/);
    if (m) out[m[1]] = m[2];
  }
  return out;
}

export { bytesToHex };

/** Reads the steps text (a JSON list of rules) and checks each against the compiled entries. */
export function parseSteps(text, compiled) {
  const t = String(text || '').trim();
  if (!t) return [];
  let list;
  try { list = JSON.parse(t); } catch { throw new Error('Steps anyone can run are a JSON list.'); }
  if (!Array.isArray(list)) throw new Error('Steps anyone can run are a JSON list.');
  if (list.length > 64) throw new Error('A project declares at most 64 steps.');
  // A companion contract's coins are never followed, so no step can run on one.
  const byName = Object.fromEntries(compiled.filter((c) => !c.companionOf).map((c) => [c.name, { entries: c.facts?.entryAbi || {} }]));
  return list.map((r) => normalizeRule(r, byName));
}

/**
 * A covenant made elsewhere (Build, or an older claimed site) brought into a project: the contract
 * row from its source and constructor values, and, once compiled, its root from the covenant's
 * current coin. The current coin may hold a later state; then the root carries that state.
 */
export function importContract(from) {
  const src = String(from?.source || '');
  if (!src.trim()) throw new Error('That covenant has no source on Covex, so it cannot be compiled here.');
  const args = Array.isArray(from?.constructor_args) ? from.constructor_args : [];
  // The record name of a contract is the identifier its source declares,
  // the same name steps, roots and the server check use. A display label never replaces it.
  const ident = (v) => (/^[A-Za-z0-9_]{1,48}$/.test(String(v || '').trim()) ? String(v).trim() : '');
  const name = ident(ctorParams(src).contract) || ident(from?.contract) || '';
  return { name, source: src, values: {}, json: JSON.stringify(args), useJson: true, facts: null, error: '' };
}

export function importRoot(facts, contractName, coin, covenantId) {
  const cid = String(covenantId || '').toLowerCase();
  if (cid && !/^[0-9a-f]{64}$/.test(cid)) throw new Error('The covenant id is 64 hex characters.');
  if (!coin || coin.unspent === false) throw new Error('This covenant has no open coin right now.');
  const txid = String(coin.tx_id || coin.txid || '').toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(txid)) throw new Error('The covenant coin has no transaction id.');
  const root = { contract: contractName, txid, index: Number(coin.index || 0), covenant_id: cid };
  const redeem = String(coin.redeem_hex || '').toLowerCase();
  if (redeem && redeem !== facts.scriptHex) {
    const pre = facts.scriptHex.slice(0, facts.stateOffset * 2);
    const suf = facts.scriptHex.slice((facts.stateOffset + facts.stateLen) * 2);
    if (!facts.stateLen || !redeem.startsWith(pre) || !redeem.endsWith(suf) || redeem.length !== facts.scriptHex.length) throw new Error('The open coin is not a coin of this contract with these constructor values.');
    root.state_hex = redeem.slice(pre.length, redeem.length - suf.length);
  }
  return root;
}

/**
 * Update an event (owner bug, 2026-12-04): turn the stored event, read in full from
 * GET /platform/projects/:id (the owner list leaves sources out), into the flow's state.
 * Throws when a contract has no source, so nothing compiles an empty source.
 */
export function eventToFlow(project) {
  const rec = project?.record || {};
  const contracts = (rec.contracts || []).map((c) => {
    if (!String(c?.source || '').trim()) throw new Error(`The stored event has no source for ${c?.name || 'a contract'}. Reload it from Covex.`);
    const args = Array.isArray(c.ctor_args) ? c.ctor_args : [];
    return { name: c.name, source: c.source, values: {}, json: JSON.stringify(args, null, 2), useJson: true, facts: null, error: '', ctorArgs: args, ...(c.companion_of ? { companionOf: c.companion_of } : {}) };
  });
  if (!contracts.length) throw new Error('The stored event has no contracts.');
  const k = rec.kind;
  return {
    id: project.id,
    contracts,
    roots: (rec.roots || []).map((r) => ({ contract: r.contract, txid: r.txid, index: Number(r.index || 0), covenant_id: r.covenant_id || '', ...(r.state_hex ? { state_hex: r.state_hex } : {}) })),
    meta: {
      name: rec.name || '',
      summary: rec.summary || '',
      feeVault: feeVaultChoice(rec.fee_vault),
      steps: Array.isArray(rec.steps) && rec.steps.length ? JSON.stringify(rec.steps, null, 2) : '',
      attesters: (rec.attesters || []).map((a) => ({ ...a, ...(a.batch || {}), batchOn: !!a.batch })),
    },
    kind: k ? {
      enabled: true, slug: k.slug || '', title: k.title || '', instance: k.instance || '', action: k.action || '',
      fields: (k.fields || []).map((f) => ({ ...f, enumText: f.enum ? Object.entries(f.enum).map(([a, b]) => `${a}: ${b}`).join(', ') : '' })),
      phaseField: k.phases?.field || '', open: (k.phases?.open || []).join(', '), live: (k.phases?.live || []).join(', '), done: (k.phases?.done || []).join(', '),
    } : null,
  };
}
