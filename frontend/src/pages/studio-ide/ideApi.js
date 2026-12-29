import { inRequestWindow } from '../../lib/approvalWindow.js';
import { verifyMessageSignature } from '../../wallet/core/signMessage.js';
import { schnorrXonlyHexFromAddress } from '../../lib/multiparty/kaspaAddress.js';
import { apiUrl } from '../../lib/apiBase.js';
import { toBase64 } from '../../lib/platform/bundle.js';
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
    if (typeof window !== 'undefined') window.dispatchEvent(new Event('covex:studio-session-changed'));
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
export const getWorkspace = (token, cid) => call(`/platform/studio/projects/${cid}?files=1`, { token }).then((r) => r.project);
export const putWorkspace = (token, cid, meta) => call(`/platform/studio/projects/${cid}`, { method: 'PUT', token, body: { meta } });
export const deleteWorkspace = (token, cid) => call(`/platform/studio/projects/${cid}`, { method: 'DELETE', token });
const PIECE = 384 * 1024;
/** Saves one file. A large file goes in pieces, because the public edge takes about 1 MB per request. */
export async function putFile(token, cid, path, bytes) {
  const url = `/platform/studio/projects/${cid}/file/${path.split('/').map(encodeURIComponent).join('/')}`;
  if (bytes.length <= PIECE) return call(url, { method: 'POST', token, body: { data: toBase64(bytes) } });
  let out = null;
  for (let at = 0; at < bytes.length; at += PIECE) {
    const part = bytes.subarray(at, Math.min(bytes.length, at + PIECE));
    for (let tries = 0; ; tries += 1) {
      try { out = await call(url, { method: 'POST', token, body: { data: toBase64(part), offset: at, total: bytes.length } }); break; } catch (e) {
        if (tries >= 3 || (e.status !== 429 && e.status !== 503 && e.status !== 502)) throw e;
        await new Promise((r) => setTimeout(r, 1000 * (tries + 1)));
      }
    }
  }
  return out;
}
export const deleteFile = (token, cid, path) => call(`/platform/studio/projects/${cid}/file/${path.split('/').map(encodeURIComponent).join('/')}`, { method: 'POST', token, body: { delete: true } });
export const snapshot = (token, cid, label) => call(`/platform/studio/projects/${cid}/snapshot`, { method: 'POST', token, body: { label } });
export const listVersions = (token, cid) => call(`/platform/studio/projects/${cid}/versions`, { token }).then((r) => r.versions || []);
export const getVersion = (token, cid, n) => call(`/platform/studio/projects/${cid}/versions/${n}`, { token }).then((r) => r.version);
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
export function readDraft(cid, owner) {
  const s = store();
  if (!s) return null;
  try {
    const draft = JSON.parse(s.getItem(DRAFT_KEY + cid) || 'null');
    return owner === undefined || forWorkspace(draft, cid, owner) ? draft : null;
  } catch { return null; }
}

export function writeDraft(cid, draft) {
  const s = store();
  if (!s) return false;
  const payload = JSON.stringify({ ...draft, at: Date.now() });
  return setItemWithEviction(s, DRAFT_KEY + cid, payload, { protectKeys: [DRAFT_KEY + cid], protectIds: [cid] }).ok;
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
    const previous = JSON.parse(store()?.getItem(DRAFT_KEY + cid) || 'null');
    if (!forWorkspace(previous, cid, owner)) return false;
    return writeDraft(cid, { files, assets, meta, ...(owner ? { owner, network:'mainnet' } : {}) });
  } catch { return false; }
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
