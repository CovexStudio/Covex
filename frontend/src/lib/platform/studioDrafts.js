// studioDrafts.js (buildform stream, gap G6). A draft is a compiled contract that has no coin yet.
// The site editor opens it under a random 64 hex id so the site, card and cover can be designed,
// previewed against a simulated coin and tested before anything is paid. Deploy to Covex then funds
// the first coin and signs the publish, which is still the one publish path. Drafts live in this
// browser; the site files are saved like any workspace.
import { setItemWithEviction } from '../storageQuota.js';

const KEY = 'covex:studio-drafts';
const HEX64 = /^[0-9a-f]{64}$/;
const local = () => { try { return typeof localStorage !== 'undefined' ? localStorage : null; } catch { return null; } };

function readAll(storage) {
  if (!storage) return [];
  try { const all = JSON.parse(storage.getItem(KEY) || '[]'); return Array.isArray(all) ? all.filter((d) => HEX64.test(String(d?.id || ''))) : []; } catch { return []; }
}

export function newDraftId(rand = (n) => globalThis.crypto.getRandomValues(new Uint8Array(n))) {
  return Array.from(rand(32), (b) => b.toString(16).padStart(2, '0')).join('');
}

export function saveDraftCovenant(d, storage = local()) {
  const id = String(d?.id || '').toLowerCase();
  if (!storage || !HEX64.test(id)) return false;
  const e = {
    id,
    contract: String(d.contract || ''),
    source: String(d.source || ''),
    constructor_args: Array.isArray(d.constructor_args) ? d.constructor_args : [],
    artifact: d.artifact && typeof d.artifact === 'object' ? d.artifact : null,
    funded_as: HEX64.test(String(d.funded_as || '')) ? String(d.funded_as) : '',
    saved_at: Date.now(),
  };
  if (!e.source) return false;
  return setItemWithEviction(storage, KEY, JSON.stringify([e, ...readAll(storage).filter((x) => x.id !== id)].slice(0, 50)), { protectIds: [id, e.funded_as].filter(Boolean) }).ok;
}

/** The draft as a My covenants entry with no coin: the editor reads it like any other entry. */
export function readDraftCovenant(id, storage = local()) {
  const k = String(id || '').toLowerCase();
  const d = readAll(storage).find((x) => x.id === k);
  if (!d) return null;
  return { covenant_id: d.id, txid: '', index: 0, address: '', contract: d.contract, source: d.source, constructor_args: d.constructor_args, artifact: d.artifact, sompi: '', owner: '', draft: true, funded_as: d.funded_as || '' };
}

export function markDraftFunded(id, cid, storage = local()) {
  const d = readAll(storage).find((x) => x.id === String(id || '').toLowerCase());
  if (!d) return false;
  return saveDraftCovenant({ ...d, funded_as: cid }, storage);
}

export function listDrafts(storage = local()) {
  return readAll(storage).filter((d) => !d.funded_as);
}

export function forgetDraft(id, storage = local()) {
  if (!storage) return;
  try { storage.setItem(KEY, JSON.stringify(readAll(storage).filter((x) => x.id !== String(id || '').toLowerCase()))); } catch { /* full */ }
}

/** The simulated coin the preview answers with while the draft has no coin. Marked simulated. */
export function simulatedCoin(facts, id, sompi = '100000000') {
  return { covenant_id: id, address: facts?.address || '', amount: String(sompi), sompi: String(sompi), unspent: true, simulated: true, redeem_hex: facts?.scriptHex || facts?.redeemHex || '', tx_id: '0'.repeat(64), index: 0 };
}
