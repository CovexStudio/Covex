import { setItemWithEviction } from '../storageQuota.js';

const KEY = 'covex:my-covenants';
const HEX64 = /^[0-9a-f]{64}$/;
const local = () => { try { return typeof localStorage !== 'undefined' ? localStorage : null; } catch { return null; } };

export function keyOf(c) {
  return String(c?.covenant_id || c?.txid || '').toLowerCase();
}

export function listMine(storage = local()) {
  if (!storage) return [];
  try {
    const all = JSON.parse(storage.getItem(KEY) || '[]');
    return Array.isArray(all) ? all.filter((c) => HEX64.test(keyOf(c))) : [];
  } catch { return []; }
}

export function readMine(key, storage = local()) {
  const k = String(key || '').toLowerCase();
  return listMine(storage).find((c) => keyOf(c) === k || String(c.txid || '') === k) || null;
}

export function saveMine(entry, storage = local()) {
  if (!storage) return false;
  const e = {
    covenant_id: HEX64.test(String(entry.covenant_id || '').toLowerCase()) ? String(entry.covenant_id).toLowerCase() : '',
    txid: HEX64.test(String(entry.txid || '').toLowerCase()) ? String(entry.txid).toLowerCase() : '',
    index: entry.index ?? 0,
    address: String(entry.address || ''),
    contract: String(entry.contract || ''),
    source: String(entry.source || ''),
    constructor_args: Array.isArray(entry.constructor_args) ? entry.constructor_args : [],
    artifact: entry.artifact && typeof entry.artifact === 'object' ? entry.artifact : null,
    sompi: String(entry.sompi || ''),
    owner: String(entry.owner || ''),
    claimed: !!entry.claimed,
    ...(['accepted','confirmed'].includes(entry.submission) && entry.network === 'mainnet' && HEX64.test(entry.script_hash) ? {
      submission:entry.submission, network:entry.network, script_hash:entry.script_hash,
      project_id:String(entry.project_id || ''), project_name:String(entry.project_name || ''),
      draft_id:String(entry.draft_id || ''),
    } : {}),
    saved_at: Date.now(),
  };
  if (!HEX64.test(keyOf(e)) || !Number.isSafeInteger(e.index) || e.index < 0 || e.index > 0xffffffff) return false;
  // A corrupt store must not be replaced with a fresh one-item list.
  try {
    const rows = JSON.parse(storage.getItem(KEY) ?? '[]');
    if (!Array.isArray(rows) || rows.some(c => !HEX64.test(keyOf(c)))) return false;
  } catch { return false; }
  const rest = listMine(storage).filter((c) => keyOf(c) !== keyOf(e));
  const protectIds = [e.covenant_id, e.txid, e.draft_id].filter(Boolean);
  return setItemWithEviction(storage, KEY, JSON.stringify([e, ...rest]), { protectIds }).ok;
}

export function forgetMine(key, storage = local(), owner) {
  if (!storage) return;
  const k = String(key || '').toLowerCase();
  try {
    const rows = JSON.parse(storage.getItem(KEY) ?? '[]');
    if (!Array.isArray(rows) || rows.some(c => !HEX64.test(keyOf(c)))) return;
    storage.setItem(KEY, JSON.stringify(rows.filter(c => keyOf(c) !== k ||
      (owner !== undefined && (c.owner || '') !== owner))));
  } catch { /* leave malformed or inaccessible data alone */ }
}

export const studioPathOf = (c) => `/studio/w/${keyOf(c)}`;

export function artifactFrom(result, contract = '') {
  const script = String(result?.script_hex || '').toLowerCase();
  if (!script || script.length % 2 || !/^[0-9a-f]+$/.test(script)) return null;
  return {
    language: String(result.language || 'silverscript'),
    contract_name: String(result.contract_name || (typeof result.contract === 'string' ? result.contract : result.contract?.name) || contract || ''),
    script_hex: script,
    abi: result.abi && typeof result.abi === 'object' ? result.abi : null,
    entries: Array.isArray(result.entries) ? result.entries : [],
    template: !!result.covenant_template,
  };
}

export function factsBody(artifact) {
  return { success: true, contract_name: artifact.contract_name, script_hex: artifact.script_hex, abi: artifact.abi || {}, entries: artifact.entries || [] };
}
