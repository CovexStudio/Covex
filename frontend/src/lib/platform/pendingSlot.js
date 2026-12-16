// pendingSlot.js (wallet stream, G2). The Covex waiting room for partly signed spends: one person
// signs their part and the spend waits on Covex, so the other signers see it in their own Covex
// Wallet session and sign without a file or link. Covex stores the unsigned spend and the
// signatures only. It never signs, never holds a key and never sends anything, and every reader
// checks the whole spend and every signature again in the browser. Spends expire after 72 hours.
import { apiUrl } from '../apiBase.js';
import { readPartial, slotDigest, toPortable } from './partialSpend.js';

const SLOT = /(?:^|[#/])slot\.([0-9a-f]{64})\b/i;
const HEX64 = /^[0-9a-f]{64}$/i;

/** The id of a waiting spend named by "slot.<id>", a link ending in it, or { slot: id }. */
export function slotIdOf(ref) {
  if (ref && typeof ref === 'object' && !Array.isArray(ref)) return typeof ref.slot === 'string' && HEX64.test(ref.slot) ? ref.slot.toLowerCase() : null;
  const m = SLOT.exec(String(ref || '').trim().slice(0, 600));
  return m ? m[1].toLowerCase() : null;
}

export const slotLink = (id, origin = (typeof location !== 'undefined' ? location.origin : '')) => `${String(origin).replace(/\/+$/, '')}/cosign#slot.${id}`;

async function call(path, init, fetchImpl) {
  const res = await (fetchImpl || ((...a) => fetch(...a)))(apiUrl(path), { headers: { accept: 'application/json', ...(init?.body ? { 'content-type': 'application/json' } : {}) }, ...init });
  const out = await res.json().catch(() => null);
  if (!res.ok || !out || out.ok === false) {
    const e = new Error(out?.message || (res.status === 404 ? 'This spend is not waiting on Covex any more. It may have expired.' : `Covex could not do that (${res.status}).`));
    e.status = res.status;
    throw e;
  }
  return out;
}

/** The digests of the signed slots of a read spend, which the server uses to check each signature. */
export function digestsOf(r) {
  const out = {};
  for (const k of Object.keys(r.sigs)) {
    const slot = r.slots[Number(k)];
    if (slot) out[k] = slotDigest(r.u, slot, r.parsed);
  }
  return out;
}

/** Puts a read spend (and the signatures it holds) in the waiting room, or joins the copy there. */
export async function putPending(r, { hours, fetchImpl } = {}) {
  if (!Object.keys(r.sigs).length) throw new Error('Sign your part first. Covex keeps only spends that someone has signed.');
  const out = await call('/platform/pending', { method: 'POST', body: JSON.stringify({ partial: toPortable(r), digests: digestsOf(r), ...(hours ? { hours } : {}) }) }, fetchImpl);
  return { id: r.id, created: !!out.created, added: out.added ?? 0, refused: out.refused ?? 0, expires_ms: out.spend?.expires_ms || 0 };
}

/** Reads a waiting spend. Every signature is checked again here; one that does not verify is dropped. */
export async function getPending(id, { fetchImpl } = {}) {
  const out = await call(`/platform/pending/${encodeURIComponent(id)}`, {}, fetchImpl);
  const r = readPartial({ covex_partial: 1, id: out.spend.id, unsigned: out.spend.unsigned, sigs: out.spend.sigs || {} });
  return { ...r, slot: r.id, expires_ms: out.spend.expires_ms };
}

/** Summaries of the live waiting spends of one signer key and/or one event. */
export async function listPending({ signer, project, limit, fetchImpl } = {}) {
  const q = new URLSearchParams();
  if (signer) q.set('signer', signer);
  if (project) q.set('project', project);
  if (limit) q.set('limit', String(limit));
  const out = await call(`/platform/pending?${q}`, {}, fetchImpl);
  return out.spends || [];
}

/** The words a signer signs to close a waiting spend (the server checks it against a slot key). */
export const closeMessage = (id) => `Covex close waiting spend ${id}`;

/** Closes a waiting spend with a signature of closeMessage(id) from a signer's wallet. */
export async function closePending(r, { signMessage, xonly, fetchImpl }) {
  const index = r.slots.findIndex((s) => s.scheme === 'schnorr' && s.signer === String(xonly).toLowerCase());
  if (index < 0) throw new Error('Only a signer of this spend can close it.');
  const signature = await signMessage(closeMessage(r.id), { hash: 'sha256' });
  const sig = String(typeof signature === 'string' ? signature : signature?.signature || '').toLowerCase();
  await call(`/platform/pending/${r.id}/retire`, { method: 'POST', body: JSON.stringify({ index: String(index), sig }) }, fetchImpl);
  return true;
}
