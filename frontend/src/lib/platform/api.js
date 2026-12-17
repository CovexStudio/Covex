// api.js (creator platform). The platform REST calls and the signed write flow: the server
// normalizes what will be stored and returns its digest, Covex Wallet signs a message naming that
// digest and a one time nonce, the server checks the signature before keeping anything.
import { apiUrl } from '../apiBase.js';
import { sha256Hex } from './codec.js';
import { toBase64 } from './bundle.js';

async function req(path, { method = 'GET', body, fetchImpl = globalThis.fetch } = {}) {
  const res = await fetchImpl(apiUrl(path), {
    method,
    headers: { accept: 'application/json', ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    cache: 'no-store',
  });
  const out = await res.json().catch(() => null);
  if (!res.ok || !out || out.ok === false) {
    const e = new Error(out?.message || out?.error || `The server answered ${res.status}.`);
    e.status = res.status; e.body = out;
    throw e;
  }
  return out;
}

export const listProjects = (q = {}, o) => req(`/platform/projects${q.owner ? `?owner=${encodeURIComponent(q.owner)}` : q.kind ? `?kind=${encodeURIComponent(q.kind)}` : ''}`, o).then((r) => r.projects || []);
export const getProject = (key, o) => req(`/platform/projects/${encodeURIComponent(key)}`, o).then((r) => r.project);
export const getInstances = (key, o, contract) => req(`/platform/projects/${encodeURIComponent(key)}/instances${contract ? `?contract=${encodeURIComponent(contract)}` : ''}`, o).then((r) => r.instances || []);
// The whole instances answer, with the server's child coin count (children).
export const getInstancesFull = (key, o) => req(`/platform/projects/${encodeURIComponent(key)}/instances`, o).then((r) => ({ ...r, instances: r.instances || [] }));
export const listKinds = (o) => req('/platform/kinds', o).then((r) => r.kinds || []);
export const getAttestations = (key, label, o, prefix) => req(`/platform/projects/${encodeURIComponent(key)}/attestations/${encodeURIComponent(label)}${prefix ? `?prefix=${encodeURIComponent(prefix)}` : ''}`, o);
export const getHistory = (key, o) => req(`/platform/projects/${encodeURIComponent(key)}/history`, o).then((r) => r.history || []);
export const getCoin = (cid, o) => req(`/platform/coins/${encodeURIComponent(cid)}`, o);
export const postHint = (body, o) => req('/platform/hints', { method: 'POST', body, ...o });
/**
 * Report new coins soon after a broadcast. The node may not show the output for a few seconds,
 * and the server then answers 409 (not unspent yet) or 503 (node busy); try again with backoff
 * so a coin is never left out of the index.
 */
export const HINT_DELAYS = Object.freeze([350, 650, 1000, 1500, 2500, 4000, 6000, 10000, 20000, 40000]);
export async function postHintSoon(body, { delays = HINT_DELAYS, wait = (ms) => new Promise((r) => setTimeout(r, ms)), post = postHint } = {}) {
  let last = null;
  for (const d of delays) {
    await wait(d);
    try { return await post(body); } catch (e) { last = e; if (e?.status !== 409 && e?.status !== 503) throw e; }
  }
  throw last || new Error('The coin hint was not accepted.');
}
export const recordDigest = (record, o) => req('/platform/digest', { method: 'POST', body: { record }, ...o });

async function challenge(purpose, target, digest, o) {
  return req(`/platform/challenge?purpose=${purpose}&target=${encodeURIComponent(target)}&digest=${digest}`, o);
}

/**
 * whether the creator could take this event off Explore right now, and why
 * (read only). The server allows it only while nobody else has put KAS into the event.
 */
export const hideCheck = (key, o) => req(`/platform/projects/${encodeURIComponent(key)}/hide-check`, o);

/**
 * the wallet that published an event takes it off Explore (onExplore false) or
 * puts it back (onExplore true) with one Covex Wallet message signature over the event id and the
 * digest of the record it signed last. No funds move. The server refuses a hide while anybody else
 * has put KAS into the event, and refuses any other wallet.
 */
export async function setOnExplore({ project, onExplore, address, signMessage }, o) {
  const purpose = onExplore ? 'show' : 'hide';
  const ch = await challenge(purpose, project.id, project.digest, o);
  const signature = await signMessage(ch.message);
  return req(`/platform/projects/${encodeURIComponent(project.id)}/${purpose}`, { method: 'POST', body: { signer_address: address, signature: sigHex(signature), nonce: ch.nonce }, ...o }).then((r) => r.project);
}

/** Publishes or updates a project. signMessage is Covex Wallet's. */
export async function publishProject({ record, projectId = null, address, signMessage }, o) {
  const d = await recordDigest(record, o);
  const ch = await challenge('project', projectId || 'new', d.digest, o);
  const signature = await signMessage(ch.message);
  return req('/platform/projects', { method: 'POST', body: { project_id: projectId || undefined, record: d.record, signer_address: address, signature: sigHex(signature), nonce: ch.nonce }, ...o });
}

export const CHUNK = 512 * 1024;
const pause = (ms) => new Promise((r) => setTimeout(r, ms));

async function retrying(fn, tries = 6) {
  for (let i = 0; ; i += 1) {
    try { return await fn(); } catch (e) {
      if (i + 1 >= tries || (e.status !== 429 && e.status !== 503)) throw e;
      await pause(1200 * (i + 1));
    }
  }
}

/** The UI declaration that goes into the signed record: the entry and each file's size and sha256. */
export function uiManifest(entry, files) {
  const out = {};
  for (const p of Object.keys(files).sort()) out[p] = { size: files[p].length, sha256: sha256Hex(files[p]) };
  return { entry, files: out };
}

/**
 * Sends the UI files right after a deploy. No second signature: the server only takes the exact
 * files the signed record declares, in pieces (the public edge takes 1 MB per request).
 * files: { path: Uint8Array }.
 */
export async function uploadEventUi({ projectId, entry, files, onProgress = () => {} }, o) {
  const begin = await req(`/platform/projects/${projectId}/site/begin`, { method: 'POST', body: { entry, files: uiManifest(entry, files).files }, ...o });
  const total = Object.values(files).reduce((n, b) => n + b.length, 0);
  let sent = 0;
  for (const p of Object.keys(files).sort()) {
    const b = files[p];
    for (let at = 0; at < b.length; at += CHUNK) {
      const part = b.subarray(at, Math.min(b.length, at + CHUNK));
      await retrying(() => req(`/platform/uploads/${begin.upload}/chunk`, { method: 'POST', body: { path: p, offset: at, data: toBase64(part) }, ...o }));
      sent += part.length;
      onProgress(sent, total);
    }
  }
  return retrying(() => req(`/platform/uploads/${begin.upload}/finish`, { method: 'POST', body: {}, ...o }));
}

/** Sends the card image the signed record declares (bytes: Uint8Array). */
export const uploadCover = ({ projectId, type, bytes }, o) => req(`/platform/projects/${projectId}/cover`, { method: 'POST', body: { type, data: toBase64(bytes) }, ...o });
// a creator's custom card file, read as text and run only in Covex's sealed card frame.
export const uploadCardCode = ({ projectId, bytes }, o) => req(`/platform/projects/${projectId}/card`, { method: 'POST', body: { data: toBase64(bytes) }, ...o });
export const cardCodeUrl = (p) => (p?.card_code?.review === 'passed' && p?.record?.card?.mode === 'code' ? apiUrl(`/platform/projects/${p.id}/card?v=${String(p.card_code.sha256).slice(0, 16)}`) : '');
/* * The event's cover video: the one.mp4 or.webm file of its own live site that record.card.video names. */
export function coverVideoUrl(p) {
  const v = String(p?.record?.card?.mode === 'code' ? '' : (p?.record?.card?.video || ''));
  const ver = Number(p?.ui?.version);
  if (!v || !/^[A-Za-z0-9._/-]+\.(mp4|webm)$/i.test(v) || v.includes('..') || p?.ui?.review !== 'passed' || !Number.isInteger(ver)) return '';
  return apiUrl(`/platform/projects/${p.id}/cover-video?v=${ver}-${encodeURIComponent(v)}`);
}
// Explore batch: one answer for everything Explore lists (GET /api/explore/bundle), and every passed
// cover in one answer (GET /api/explore/covers?v=key) that the browser keeps while the key is the same.
// A cover from that answer is used only when its sha256 matches the project's own cover record.
const coverData = new Map();
export function setCoverData(covers) {
  if (!covers || typeof covers !== 'object') return 0;
  let n = 0;
  for (const [id, c] of Object.entries(covers)) {
    if (!c || typeof c.data !== 'string' || typeof c.sha256 !== 'string') continue;
    // An SVG cover is drawn from its text (movingCover.js), so it is handed over there instead.
    if (/svg/i.test(String(c.type || ''))) continue;
    const prev = coverData.get(id);
    if (prev && prev.sha256 === c.sha256) { n += 1; continue; }
    let url = '';
    try {
      const bin = atob(c.data);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
      const type = String(c.type || 'image/png');
      url = (typeof URL !== 'undefined' && URL.createObjectURL && typeof Blob !== 'undefined')
        ? URL.createObjectURL(new Blob([bytes], { type }))
        : `data:${type};base64,${c.data}`;
    } catch { continue; }
    if (prev && prev.url.startsWith('blob:') && URL.revokeObjectURL) { try { URL.revokeObjectURL(prev.url); } catch { /* ignore */ } }
    coverData.set(id, { sha256: c.sha256, url });
    n += 1;
  }
  return n;
}
export function resetCoverDataForTest() { coverData.clear(); }
export const coverUrl = (p) => {
  if (p?.cover?.review !== 'passed') return '';
  const sha = String(p.cover.sha256);
  const hit = coverData.get(p.id);
  if (hit && hit.sha256 === sha) return hit.url;
  return apiUrl(`/platform/projects/${p.id}/cover?v=${sha.slice(0, 16)}`);
};
export const getExploreBundle = (o) => req('/explore/bundle', o);
export async function getExploreCovers(key, { fetchImpl = globalThis.fetch } = {}) {
  // Not no-store: the answer for a key never changes, so the browser may keep it.
  const res = await fetchImpl(apiUrl(`/explore/covers?v=${encodeURIComponent(key)}`), { headers: { accept: 'application/json' } });
  const out = await res.json().catch(() => null);
  if (!res.ok || !out || out.ok === false || !out.covers) throw new Error(`The server answered ${res.status}.`);
  return out;
}

/**
 * Deploy to Covex: one wallet signature over the record (covenant, UI and site, listing), then the
 * declared UI files and card image follow. Returns the stored event.
 */
export async function deployEvent({ record, projectId = null, address, signMessage, uiFiles, cover = null, cardCode = null, onProgress = () => {} }, o) {
  const out = await publishProject({ record, projectId, address, signMessage }, o);
  const event = out.project;
  if (event.ui?.review === 'pending') await uploadEventUi({ projectId: event.id, entry: record.ui.entry, files: uiFiles, onProgress }, o);
  if (cover && event.cover?.review === 'pending') await uploadCover({ projectId: event.id, type: cover.type, bytes: cover.bytes }, o);
  if (cardCode && event.card_code?.review === 'pending') await uploadCardCode({ projectId: event.id, bytes: cardCode.bytes }, o);
  return getProject(event.id, o);
}

function sigHex(s) {
  if (typeof s === 'string') return s;
  return String(s?.signature || s?.signatureHex || s?.sig || '');
}

const HEX64 = /^[0-9a-f]{64}$/;
const hexOr = (v, max) => (typeof v === 'string' && /^[0-9a-fA-F]*$/.test(v) && v.length <= max ? v.toLowerCase() : '');
/**
 * One public transaction from the public Kaspa REST index, trimmed to plain fields a site can use:
 * every input's outpoint and signature script (so a site can read witness arguments of an
 * earlier step) and every output's value, script and covenant fields. Read only.
 */
export async function readTx(txid, { fetchImpl = globalThis.fetch } = {}) {
  const id = String(txid || '').toLowerCase();
  if (!HEX64.test(id)) throw new Error('txid must be 64 hex.');
  const r = await fetchImpl(`https://api.kaspa.org/transactions/${id}?resolve_previous_outpoints=no`, { headers: { accept: 'application/json' }, cache: 'no-store' });
  if (!r.ok) throw new Error(r.status === 404 ? 'The public index does not know this transaction yet.' : `The public index answered ${r.status}.`);
  const d = await r.json();
  if (!d || String(d.transaction_id || '').toLowerCase() !== id) throw new Error('The public index answered for another transaction.');
  const ins = (Array.isArray(d.inputs) ? d.inputs : []).slice(0, 256).sort((a, b) => Number(a?.index) - Number(b?.index));
  const outs = (Array.isArray(d.outputs) ? d.outputs : []).slice(0, 256).sort((a, b) => Number(a?.index) - Number(b?.index));
  return {
    txid: id,
    accepted: d.is_accepted === true,
    block_time: Number.isSafeInteger(d.block_time) ? d.block_time : null,
    payload: hexOr(d.payload, 20000),
    inputs: ins.map((i) => ({
      txid: hexOr(i?.previous_outpoint_hash, 64), index: Number(i?.previous_outpoint_index ?? 0),
      signature_script: hexOr(i?.signature_script, 400000), compute_budget: Number(i?.compute_budget ?? 0),
    })),
    outputs: outs.map((o) => ({
      amount: String(o?.amount ?? '0'), script: hexOr(o?.script_public_key, 20000),
      covenant_id: HEX64.test(String(o?.covenant_id || '').toLowerCase()) ? String(o.covenant_id).toLowerCase() : null,
      authorizing_input: Number.isSafeInteger(o?.covenant_authorizing_input) ? o.covenant_authorizing_input : null,
    })),
  };
}
