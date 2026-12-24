import { safeUint, uint64 } from '../exactUint.js';
import { canonical, creatorProof } from './publication.js';
import { verifyMessageSignature } from '../../wallet/core/signMessage.js';
import { schnorrXonlyHexFromAddress } from '../multiparty/kaspaAddress.js';
// api.js (creator platform). The platform REST calls and the signed write flow: the server
// normalizes what will be stored and returns its digest, Covex Wallet signs a message naming that
// digest and a one time nonce, the server checks the signature before keeping anything.
import { inRequestWindow } from '../approvalWindow.js';
import { apiUrl } from '../apiBase.js';
import { sha256Hex } from './codec.js';
import { toBase64 } from './bundle.js';

function req(path, options = {}) {
  const mutating = options.method === 'POST';
  const failure = mutating
    ? 'Covex did not confirm the update. Check the current event before trying again.'
    : 'The event service took too long to respond. Refresh to try again.';
  return inRequestWindow(signal => readReply(path, { ...options, signal }),
    mutating ? 60000 : 15000, failure, options.signal);
}

async function readReply(path, { method = 'GET', body, fetchImpl = globalThis.fetch, signal }) {
  const res = await fetchImpl(apiUrl(path), {
    method, signal,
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
export const getInstancesFull = (key, o, contract) => req(`/platform/projects/${encodeURIComponent(key)}/instances${contract ? `?contract=${encodeURIComponent(contract)}` : ''}`, o).then(r => {
  if (!Array.isArray(r.instances)) throw new Error('The event service did not return a list of outputs.');
  return r;
});
export const listKinds = (o) => req('/platform/kinds', o).then((r) => r.kinds || []);
export const getWalletStorage = (address, network = 'mainnet', o) => req(`/platform/storage?address=${encodeURIComponent(address)}&network=${encodeURIComponent(network)}`, o);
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

function checkCreator(isCurrent) {
  if (isCurrent && !isCurrent()) throw new Error('The selected wallet changed. Check the event before trying again.');
}

async function authorizeChange(purpose, target, digest, address, signMessage, options, isCurrent) {
  checkCreator(isCurrent);
  const key = schnorrXonlyHexFromAddress(address);
  if (!key || !HEX64.test(digest) || !(HEX64.test(target) || (purpose === 'project' && target === 'new'))) {
    throw new Error('Review the creator address and event version before signing.');
  }
  const ch = await challenge(purpose, target, digest, options);
  const expected = ['Covex creator platform', 'purpose: ' + purpose, 'target: ' + target,
    'digest: ' + digest, 'nonce: ' + ch.nonce].join('\n');
  if (!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(ch.nonce) || ch.message !== expected) {
    throw new Error('The publication request changed. Reload the event before signing.');
  }
  checkCreator(isCurrent);
  const signature = sigHex(await inRequestWindow(signal => signMessage(expected, null, signal),
    180000, 'The approval expired. Review the event again.', options?.signal));
  checkCreator(isCurrent);
  if (!verifyMessageSignature(signature, expected, key)) {
    throw new Error('The signature does not match the selected creator. Reconnect your wallet.');
  }
  return { signer_address: address, signature, nonce: ch.nonce };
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
export async function setOnExplore({ project, onExplore, address, signMessage, isCurrent }, o) {
  const {id, digest, owner_address, owner_xonly, revision} = project;
  const purpose = onExplore ? 'show' : 'hide';
  if (typeof onExplore !== 'boolean' || address !== owner_address || owner_xonly !== schnorrXonlyHexFromAddress(address)) {
    throw new Error('Connect the wallet that published this event.');
  }
  const body = await authorizeChange(purpose, id, digest, address, signMessage, o, isCurrent);
  checkCreator(isCurrent);
  const { project: result } = await req('/platform/projects/' + id + '/' + purpose, { ...o, method: 'POST', body });
  checkCreator(isCurrent);
  if (result?.id !== id || result.digest !== digest || result.owner_address !== address ||
      result.owner_xonly !== owner_xonly || result.revision !== revision ||
      result.creator_hidden_now !== !onExplore) throw new Error('Listing change unconfirmed. Refresh the event to check its visibility.');
  return result;
}

/** Publishes or updates a project. signMessage is Covex Wallet's. */
export async function publishProject({ record, projectId = null, address, signMessage, isCurrent }, o) {
  const input = JSON.parse(JSON.stringify(record));
  checkCreator(isCurrent);
  const [{reviewPublication}, response] = await Promise.all([import('./publicationReview.js'), recordDigest(input, o)]);
  const d = reviewPublication(input, response, address, projectId);
  const proof = await authorizeChange('project', projectId || 'new', d.digest, address, signMessage, o, isCurrent);
  checkCreator(isCurrent);
  const result = await req('/platform/projects', { ...o, method: 'POST', body: { project_id: projectId || undefined, record: d.record, ...proof } });
  checkCreator(isCurrent);
  const published = result.project;
  if (published?.digest !== d.digest || published.owner_address !== address || published.id !== d.id ||
      !Number.isSafeInteger(published.revision) || published.revision < 1 ||
      published.ui?.digest !== d.record.ui.digest || published.signature !== proof.signature ||
      !published.signed_message?.endsWith('\nnonce: ' + proof.nonce) || creatorProof(published) !== true) {
    throw new Error('Publication could not be verified. Check My covenants before retrying.');
  }
  return result;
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
  const {interfaceDigest} = await import('./publicationReview.js');
  const digest = interfaceDigest(uiManifest(entry, files));
  if (!HEX64.test(begin.upload) || begin.digest !== digest) throw new Error('The file list changed. Check the event before retrying.');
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
  const receipt = await req(`/platform/uploads/${begin.upload}/finish`, { method: 'POST', body: {}, ...o });
  if (receipt.digest !== digest || !Number.isSafeInteger(receipt.version) || receipt.version < 1) {
    throw new Error('The interface upload could not be verified. Refresh the event to inspect the published version.');
  }
  return receipt;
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
    let url;
    try {
      const bin = atob(c.data);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
      if (sha256Hex(bytes) !== c.sha256) continue;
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
export async function getExploreCovers(key, { fetchImpl = globalThis.fetch, signal } = {}) {
  // Not no-store: the answer for a key never changes, so the browser may keep it.
  const res = await fetchImpl(apiUrl(`/explore/covers?v=${encodeURIComponent(key)}`), { signal, headers: { accept: 'application/json' } });
  const out = await res.json().catch(() => null);
  if (!res.ok || !out || out.ok === false || !out.covers) throw new Error(`The server answered ${res.status}.`);
  return out;
}

/**
 * Deploy to Covex: one wallet signature over the record (covenant, UI and site, listing), then the
 * declared UI files and card image follow. Returns the stored event.
 */
export async function deployEvent({ record, projectId = null, address, signMessage, isCurrent, uiFiles, cover = null, cardCode = null, onProgress = () => {} }, o) {
  // A file editor may change while the wallet is open. Retain the exact
  // reviewed bytes and never upload later edits under that approval.
  const snapshot = uiFiles && Object.fromEntries(Object.entries(uiFiles).map(([path, bytes]) => [path, new Uint8Array(bytes)]));
  const image = cover && { type:cover.type, bytes:new Uint8Array(cover.bytes) };
  const code = cardCode && new Uint8Array(cardCode.bytes);
  const matches = (bytes, meta) => bytes.length === meta?.size && sha256Hex(bytes) === meta.sha256;
  if ((snapshot && canonical(uiManifest(record.ui.entry, snapshot).files) !== canonical(record.ui.files)) ||
      (image && (image.type !== record.cover?.type || !matches(image.bytes,record.cover))) ||
      (code && !matches(code,record.card?.code))) throw new Error('Files changed since review. Check the current files before publishing.');
  const { project: event } = await publishProject({ record, projectId, address, signMessage, isCurrent }, o);
  if (event.ui.review === 'pending' && !snapshot) throw new Error('The publication needs its original interface files. Open the saved project to upload them.');
  const files = event.ui.review === 'pending'
    ? await uploadEventUi({ projectId: event.id, entry: event.record.ui.entry, files: snapshot, onProgress }, o)
    : event.ui;
  if (image && event.cover?.review === 'pending') await uploadCover({ projectId: event.id, ...image }, o);
  if (code && event.card_code?.review === 'pending') await uploadCardCode({ projectId: event.id, bytes: code }, o);
  const current = await getProject(event.id, o);
  checkCreator(isCurrent);
  if (current?.id !== event.id || current.digest !== event.digest || current.owner_address !== address ||
      current.signature !== event.signature || current.revision !== event.revision || current.ui?.digest !== files.digest ||
      current.ui?.version !== files.version || current.ui?.review !== files.review ||
      (image && current.cover?.sha256 !== event.record.cover.sha256) ||
      (code && current.card_code?.sha256 !== event.record.card.code.sha256) ||
      creatorProof(current) !== true) throw new Error('The published version changed. Refresh the event to inspect it.');
  return current;
}

function sigHex(s) {
  if (typeof s === 'string') return s;
  return String(s?.signature || s?.signatureHex || s?.sig || '');
}

const HEX64 = /^[0-9a-f]{64}$/;
const hexOr = (v, max) => (typeof v === 'string' && /^[0-9a-fA-F]*$/.test(v) && v.length <= max ? v.toLowerCase() : '');
// Keep original indexes and exact values for the public history panel. This
// raw index response is never returned through the site bridge.
export async function readIndexedTx(txid, { fetchImpl = globalThis.fetch, signal } = {}) {
  const id = String(txid || '').toLowerCase();
  if (!HEX64.test(id)) throw new Error('txid must be 64 hex.');
  const r = await fetchImpl(`https://api.kaspa.org/transactions/${id}?resolve_previous_outpoints=no`, { signal, headers: { accept: 'application/json' }, cache: 'no-store' });
  if (!r.ok) throw new Error(r.status === 404 ? 'The public index does not know this transaction yet.' : `The public index answered ${r.status}.`);
  const d = await r.json();
  if (!d || String(d.transaction_id || '').toLowerCase() !== id) throw new Error('The public index answered for another transaction.');
  return d;
}

/**
 * One public transaction from the public Kaspa REST index, trimmed to plain fields a site can use:
 * every input's outpoint and signature script (so a site can read witness arguments of an
 * earlier step) and every output's value, script and covenant fields. Read only.
 */
export async function readTx(txid, options) {
  const id = String(txid || '').toLowerCase();
  const d = await readIndexedTx(id, options);
  // The SDK exposes positional arrays, so omission, truncation or duplicate
  // indexes must never move a different output into the requested slot.
  function ordered(rows) {
    if (!Array.isArray(rows) || rows.length > 256) throw new Error('Incomplete transaction index.');
    const sorted = rows.slice().sort((a,b) => safeUint(a?.index) - safeUint(b?.index));
    if (sorted.some((row,i) => safeUint(row?.index) !== i)) throw new Error('Incomplete transaction index.');
    return sorted;
  }
  const ins = ordered(d.inputs);
  const outs = ordered(d.outputs);
  if (ins.some(i => safeUint(i.previous_outpoint_index) === null || safeUint(i.previous_outpoint_index) > 0xffffffff) ||
      outs.some(o => uint64(o.amount) === null)) throw new Error('Incomplete transaction values.');
  return {
    txid: id,
    accepted: d.is_accepted === true,
    block_time: Number.isSafeInteger(d.block_time) ? d.block_time : null,
    payload: hexOr(d.payload, 20000),
    inputs: ins.map((i) => ({
      txid: hexOr(i?.previous_outpoint_hash, 64), index: safeUint(i.previous_outpoint_index),
      signature_script: hexOr(i?.signature_script, 400000), compute_budget: Number(i?.compute_budget ?? 0),
    })),
    outputs: outs.map((o) => ({
      amount: String(uint64(o.amount)), script: hexOr(o?.script_public_key, 20000),
      covenant_id: HEX64.test(String(o?.covenant_id || '').toLowerCase()) ? String(o.covenant_id).toLowerCase() : null,
      authorizing_input: Number.isSafeInteger(o?.covenant_authorizing_input) ? o.covenant_authorizing_input : null,
    })),
  };
}
