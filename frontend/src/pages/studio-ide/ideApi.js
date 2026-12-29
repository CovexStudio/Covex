import { inRequestWindow } from '../../lib/approvalWindow.js';
import { verifyMessageSignature } from '../../wallet/core/signMessage.js';
import { schnorrXonlyHexFromAddress } from '../../lib/multiparty/kaspaAddress.js';
import { apiUrl } from '../../lib/apiBase.js';
import { fileLimit, pathOk, toBase64, typeOk } from '../../lib/platform/bundle.js';
import { bytesToHex, sha256Hex } from '../../lib/platform/codec.js';
import { setItemWithEviction } from '../../lib/storageQuota.js';

const TOKEN_KEY = 'covex:studio-session';
const DRAFT_KEY = 'covex:studio-draft:';

function store() {
  try { return typeof localStorage !== 'undefined' ? localStorage : null; } catch { return null; }
}

export function readSession(address) {
  const s = store();
  if (!s) return null;
  try {
    const all = JSON.parse(s.getItem(TOKEN_KEY) || '{}');
    const live = (v) => v && v.token && v.expires * 1000 > Date.now() + 60000;
    if (address) return live(all[address]) ? { ...all[address], address } : null;
    const best = Object.entries(all).filter(([, v]) => live(v)).sort((a, b) => b[1].expires - a[1].expires)[0];
    return best ? { ...best[1], address: best[0] } : null;
  } catch { return null; }
}

function writeSession(address, v) {
  const s = store();
  if (!s) return;
  try {
    const all = JSON.parse(s.getItem(TOKEN_KEY) || '{}');
    if (v) all[address] = v; else delete all[address];
    s.setItem(TOKEN_KEY, JSON.stringify(all));
  } catch { return; }
}

export function forgetSession(address) { writeSession(address, null); }

function call(path, options = {}) {
  return inRequestWindow(signal => request(path, { ...options, signal }), 30000,
    'Studio did not respond. Keep this tab open and check your saved changes before retrying.', options.signal);
}

async function request(path, { method = 'GET', body, token, signal } = {}) {
  const r = await fetch(apiUrl(path), {
    method, signal,
    headers: { accept: 'application/json', ...(body ? { 'content-type': 'application/json' } : {}), ...(token ? { 'x-covex-studio': token } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    cache: 'no-store',
  });
  const out = await r.json().catch(() => null);
  if (!r.ok || !out || out.ok === false) {
    const e = new Error(out?.message || `The server answered ${r.status}.`);
    e.status = r.status;
    e.code = out?.error || '';
    throw e;
  }
  return out;
}

function sigHex(s) {
  if (typeof s === 'string') return s;
  return String(s?.signature || s?.signatureHex || s?.sig || '');
}

export async function openSession(address, signMessage, current = () => true) {
  const key = schnorrXonlyHexFromAddress(address);
  if (!key || !current()) throw new Error('Connect the workspace owner to sign in.');
  const ch = await call(`/platform/studio/challenge?address=${encodeURIComponent(address)}`);
  const expected = ['Covex Studio', 'purpose: workspace', 'address: ' + address, 'nonce: ' + ch.nonce].join('\n');
  if (!current() || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(ch.nonce) || ch.message !== expected) {
    throw new Error('The workspace request changed. Reconnect your wallet and try again.');
  }
  const signature = sigHex(await inRequestWindow(signal => signMessage(expected, null, signal), 180000,
    'Studio approval expired. Sign in again.'));
  if (!current() || !verifyMessageSignature(signature, expected, key)) {
    throw new Error('The signature does not match the active workspace account.');
  }
  const out = await call('/platform/studio/session', { method: 'POST', body: { address, signature, nonce: ch.nonce } });
  if (!current() || out.address !== address || !/^[0-9a-f]{64}$/.test(out.token) ||
      !Number.isSafeInteger(out.expires) || out.expires * 1000 <= Date.now()) {
    throw new Error('Studio could not verify the session. Sign in again.');
  }
  const v = { token: out.token, expires: out.expires };
  writeSession(address, v);
  return { ...v, address };
}

export const listWorkspaces = (token, signal) => call('/platform/studio/projects', { token, signal }).then((r) => {
  if (!Array.isArray(r?.projects)) throw new Error('Missing Studio projects.');
  return r.projects;
});
const PIECE = 384 * 1024;
const validId = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
export const validRevision = value => Number.isSafeInteger(value?.rev) && value.rev > 0 &&
  typeof value.view === 'string' && /^[a-f0-9]{32}$/.test(value.view);

function workspaceUrl(token, cid) {
  if (!validId(token) || !validId(cid)) throw new Error('Reopen this workspace with its original account.');
  return '/platform/studio/projects/' + cid;
}

function fileUrl(token, cid, path) {
  if (typeof path !== 'string' || !pathOk(path) || !typeOk(path) || path.split('/').includes('.')) {
    throw new Error('Check the workspace file name and type.');
  }
  return workspaceUrl(token, cid) + '/file/' + path.split('/').map(encodeURIComponent).join('/');
}

function guard(revision, creating = false) {
  if (creating && revision?.rev === 0 && revision.view === undefined) return { expected_rev: 0 };
  if (!validRevision(revision)) throw new Error('Reopen the saved workspace to check its revision.');
  return { expected_rev: revision.rev, expected_view: revision.view };
}

function checkActive(options) {
  if (options.signal?.aborted || (options.current && !options.current())) {
    throw new Error('The active workspace changed. Keep your local edits and reopen the correct project.');
  }
}

function uncertain() {
  const err = new Error('Studio could not confirm the saved revision. Keep your local copy and reopen the workspace to compare.');
  err.code = 'unconfirmed_revision';
  return err;
}

// Even a successful HTTP response must identify the exact requested commit.
// Retrying against a newly read revision would silently overwrite another tab.
async function mutate(url, token, method, body, options, { advance = true, next } = {}) {
  checkActive(options);
  const out = await call(url, { method, token, body, signal: options.signal });
  checkActive(options);
  if (out.ok !== true) throw uncertain();
  if (next !== undefined) {
    if (out.next !== next || 'rev' in out || 'view' in out) throw uncertain();
  } else if (!validRevision(out) || 'next' in out || out.rev !== body.expected_rev + Number(advance) ||
      (body.expected_rev !== 0 && out.view !== body.expected_view)) {
    throw uncertain();
  }
  return out;
}

export async function getWorkspace(token, cid, signal) {
  const out = await call(workspaceUrl(token, cid) + '?files=1', { token, signal });
  if (out.ok !== true || out.project?.cid !== cid || !validRevision(out.project)) throw uncertain();
  return out.project;
}

export async function checkWorkspace(token, cid, owner, revision, options = {}) {
  guard(revision);
  checkActive(options);
  const p = await getWorkspace(token, cid, options.signal);
  checkActive(options);
  if (p.owner !== owner || p.rev !== revision.rev || p.view !== revision.view) throw uncertain();
  return p;
}

// A cached token is indexed by the last account used in this browser.
// A missing project cannot tell us which account actually owns that token.
export async function requireStudioOwner(token, owner, options = {}) {
  checkActive(options);
  if (!validId(token) || typeof owner !== 'string' || !owner.trim()) {
    throw new Error('Sign in with the workspace owner before saving.');
  }
  const out = await call('/platform/studio/me', { token, signal: options.signal });
  checkActive(options);
  if (out.ok !== true || typeof out.address !== 'string' || !out.address.trim()) {
    throw new Error('Studio could not verify the current account. Keep this tab open and try again.');
  }
  if (out.address !== owner) {
    const error = new Error('This Studio session belongs to another account. Sign in again with the workspace owner.');
    // Drop the stale cache entry through the existing expired-session recovery path.
    error.status = 401;
    error.code = 'owner_mismatch';
    throw error;
  }
  return owner;
}

export async function putWorkspace(token, cid, meta, revision, options = {}) {
  const url = workspaceUrl(token, cid);
  const expected = guard(revision, true);
  const owner = options.owner;
  const creating = expected.expected_rev === 0;
  // Keep the reviewed metadata stable while checking the session.
  const details = creating ? JSON.parse(JSON.stringify(meta)) : meta;
  if (creating || owner !== undefined) {
    for (const recorded of [details?.owner, details?.covenant?.owner]) {
      if (recorded != null && recorded !== '' && recorded !== owner) {
        throw new Error('Open this workspace with its original account.');
      }
    }
  }
  if (creating) await requireStudioOwner(token, owner, options);
  const out = await mutate(url, token, 'PUT', { meta: details, ...expected }, options);
  if (out.project?.cid !== cid || out.project.rev !== out.rev) throw uncertain();
  return out;
}

export async function deleteWorkspace(token, cid, revision, options = {}) {
  if (options.confirmed !== true) throw new Error('Confirm workspace deletion first.');
  return mutate(workspaceUrl(token, cid), token, 'DELETE', guard(revision), options, { advance: false });
}

/** Large uploads cross the public edge in pieces, with one digest for the complete file. */
export async function putFile(token, cid, path, bytes, revision, options = {}) {
  const url = fileUrl(token, cid, path);
  const base = guard(revision);
  checkActive(options);
  if (!(bytes instanceof Uint8Array) || bytes.length > fileLimit(path)) throw new Error('Check the size and contents of ' + path + '.');
  const sha256 = bytes.length > PIECE && globalThis.crypto?.subtle
    ? bytesToHex(new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', bytes)))
    : sha256Hex(bytes);
  if (bytes.length <= PIECE) {
    return mutate(url, token, 'POST', { ...base, data: toBase64(bytes), sha256 }, options);
  }
  const upload_id = bytesToHex(globalThis.crypto.getRandomValues(new Uint8Array(16)));
  for (let offset = 0; offset < bytes.length; offset += PIECE) {
    const end = Math.min(offset + PIECE, bytes.length);
    const data = toBase64(bytes.subarray(offset, end));
    const body = { ...base, data, sha256, upload_id, offset, total: bytes.length };
    const last = end === bytes.length;
    for (let tries = 0; ; tries += 1) {
      try {
        const out = await mutate(url, token, 'POST', body, options, { next: last ? undefined : end });
        if (last) return out;
        break;
      } catch (e) {
        // Only replay a refused request or a retryable intermediate piece.
        // A final commit with a lost response must be reconciled by reading.
        if (tries >= 3 || !(e.status === 429 || (!last && [502, 503].includes(e.status)))) throw e;
        await new Promise(resolve => setTimeout(resolve, 1000 * (tries + 1)));
      }
    }
  }
  throw uncertain();
}

export async function deleteFile(token, cid, path, revision, options = {}) {
  if (options.confirmed !== true) throw new Error('Review the files to remove before continuing.');
  return mutate(fileUrl(token, cid, path), token, 'POST', { delete: true, ...guard(revision) }, options);
}

export async function snapshot(token, cid, label, revision, options = {}) {
  const out = await mutate(workspaceUrl(token, cid) + '/snapshot', token, 'POST',
    { label, ...guard(revision) }, options, { advance: false });
  if (!Number.isSafeInteger(out.n) || out.n < 1) throw uncertain();
  return out;
}

export async function listVersions(token, cid, signal) {
  const out = await call(workspaceUrl(token, cid) + '/versions', { token, signal });
  if (out.ok !== true || !Array.isArray(out.versions) ||
      out.versions.some(v => !Number.isSafeInteger(v?.n) || v.n < 1 || !Number.isSafeInteger(v.rev) || v.rev < 1)) {
    throw new Error('Studio could not read the saved versions. Try again.');
  }
  return out.versions;
}

export async function getVersion(token, cid, n, signal) {
  if (!Number.isSafeInteger(n) || n < 1) throw new Error('Choose a saved version.');
  const out = await call(workspaceUrl(token, cid) + '/versions/' + n, { token, signal });
  if (out.ok !== true || out.version?.n !== n || !Number.isSafeInteger(out.version.rev) || out.version.rev < 1) {
    throw new Error('This saved version has changed. Check the version list again.');
  }
  return out.version;
}

export const viewUrl = (view, rev, entry = 'index.html') => apiUrl(`/platform/studio/view/${view}/${rev}/${entry}`);

export function fromBase64(s) {
  const bin = atob(String(s || ''));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
  return out;
}

// Legacy drafts may have no scope. Respect any recorded owner and
// network, including in files created before the explicit scope fields.
function forWorkspace(draft, cid, owner) {
  const original = draft?.meta?.covenant;
  return (!draft?.network || draft.network === 'mainnet') &&
    (!original?.network || original.network === 'mainnet') &&
    (!draft?.owner || draft.owner === owner) &&
    (!original?.owner || original.owner === owner) &&
    (!original?.covenant_id || original.covenant_id === cid || original.txid === cid);
}

const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
function validDraft(draft) {
  if (!record(draft) || !record(draft.files) ||
      Object.values(draft.files).some(text => typeof text !== 'string')) return false;
  const { meta, assets } = draft;
  if (meta != null) {
    if (!record(meta)) return false;
    for (const field of ['name', 'summary', 'event_id', 'fee_vault']) {
      if (Object.hasOwn(meta, field) && typeof meta[field] !== 'string') return false;
    }
    if ((meta.kind != null && !record(meta.kind)) ||
        (meta.feeds != null && !Array.isArray(meta.feeds)) ||
        (meta.steps != null && !Array.isArray(meta.steps))) return false;
  }
  if (assets == null) return true;
  if (!record(assets)) return false;
  for (const [path, data] of Object.entries(assets)) {
    if (Object.hasOwn(draft.files, path) || typeof data !== 'string' ||
        data.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(data)) return false;
    // Validate the trailing padding bits without decoding every binary in the gallery.
    const tail = data.slice(-4);
    if (btoa(atob(tail)) !== tail) return false;
  }
  return true;
}

// Keep a damaged draft distinct from a missing one. Neither automatic saves
// nor a funded-project handoff may replace the original bytes during recovery.
export function readDraftState(cid, owner) {
  const s = store();
  const empty = { draft: null, problem: '' };
  if (!s) return empty;
  try {
    const raw = s.getItem(DRAFT_KEY + cid);
    if (raw == null) return empty;
    const draft = JSON.parse(raw);
    if (owner !== undefined && !forWorkspace(draft, cid, owner)) return empty;
    if (validDraft(draft)) return { draft, problem: '' };
  } catch { /* Preserve unreadable data, including invalid JSON. */ }
  return { draft: null, problem: 'Studio could not read this browser draft. The original data is unchanged. Check your saved workspace or a backup.' };
}

export function readDraft(cid, owner) {
  return readDraftState(cid, owner).draft;
}

function storeDraft(cid, draft) {
  const s = store();
  if (!s || !validDraft(draft)) return false;
  const payload = JSON.stringify({ ...draft, at: Date.now() });
  return setItemWithEviction(s, DRAFT_KEY + cid, payload, { protectKeys: [DRAFT_KEY + cid], protectIds: [cid] }).ok;
}

export function writeDraft(cid, draft) {
  const previous = readDraftState(cid);
  if (previous.problem || !forWorkspace(previous.draft, cid, draft?.owner || '')) return false;
  return storeDraft(cid, draft);
}

// Keep legacy text files readable. Binary assets are separate so a refreshed
// workspace never interprets image or video bytes as editable text.
export function localFiles(draft) {
  const files = Object.fromEntries(Object.entries(draft.files).map(([path, text]) => [path, { text }]));
  for (const [path, data] of Object.entries(draft.assets || {})) {
    if (!Object.hasOwn(files, path) && typeof data === 'string') {
      files[path] = { bytes: fromBase64(data) };
    }
  }
  return files;
}

export function saveLocalFiles(cid, workspace, meta, owner = '') {
  const files = Object.create(null);
  const assets = Object.create(null);
  let size = 0;
  try {
    for (const [path, file] of Object.entries(workspace)) {
      if (file.bytes) {
        size += file.bytes.length;
        // A large video would exceed the browser quota. Keep the last complete
        // local version until the creator exports or saves to their account.
        if (size > 4 * 1024 * 1024) return false;
        assets[path] = toBase64(file.bytes);
      } else files[path] = file.text ?? '';
    }
    const { draft: previous, problem } = readDraftState(cid);
    if (problem || !forWorkspace(previous, cid, owner)) return false;
    const next = { files, assets, meta, ...(owner ? { owner, network:'mainnet' } : {}) };
    // Opening the same draft in two tabs must not look like a new edit.
    if (previous && JSON.stringify({ ...previous, at: undefined }) === JSON.stringify(next)) return true;
    return storeDraft(cid, next);
  } catch { return false; }
}

// Each mounted editor retains the local draft it actually opened. Keep an
// independently updated or removed browser copy intact until it is reviewed.
export function draftWriter(cid, owner) {
  const key = DRAFT_KEY + cid;
  const read = () => {
    try { return store()?.getItem(key) ?? null; } catch { return undefined; }
  };
  let baseline = read();
  return (id, files, meta, account) => {
    if (id !== cid || account !== owner || baseline === undefined || read() !== baseline) return false;
    if (!saveLocalFiles(cid, files, meta, owner)) return false;
    baseline = read();
    return baseline !== undefined;
  };
}

// A generated starter is never a newer local version. Clock order alone
// cannot establish which files to keep when two devices have made changes.
export function workspaceChoice(remote, local, pristineStarter) {
  if (!remote || !Object.keys(remote).length) return 'upload';
  if (pristineStarter) return 'restore';
  if (Object.keys(remote).length !== Object.keys(local).length) return 'conflict';
  for (const [path, encoded] of Object.entries(remote)) {
    if (!Object.hasOwn(local, path)) return 'conflict';
    const file = local[path];
    if (encoded !== toBase64(file.bytes || new TextEncoder().encode(file.text ?? ''))) return 'conflict';
  }
  return 'equal';
}
