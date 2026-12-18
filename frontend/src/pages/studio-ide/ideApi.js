import { apiUrl } from '../../lib/apiBase.js';
import { toBase64 } from '../../lib/platform/bundle.js';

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

async function call(path, { method = 'GET', body, token, signal } = {}) {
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

export async function openSession(address, signMessage) {
  const ch = await call(`/platform/studio/challenge?address=${encodeURIComponent(address)}`);
  const signature = sigHex(await signMessage(ch.message));
  if (!signature) throw new Error('The wallet did not sign.');
  const out = await call('/platform/studio/session', { method: 'POST', body: { address, signature, nonce: ch.nonce } });
  const v = { token: out.token, expires: out.expires };
  writeSession(address, v);
  return { ...v, address };
}

export const listWorkspaces = (token, signal) => call('/platform/studio/projects', { token, signal }).then((r) => r.projects || []);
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

export function readDraft(cid) {
  const s = store();
  if (!s) return null;
  try { return JSON.parse(s.getItem(DRAFT_KEY + cid) || 'null'); } catch { return null; }
}

export function writeDraft(cid, draft) {
  const s = store();
  if (!s) return false;
  try { s.setItem(DRAFT_KEY + cid, JSON.stringify({ ...draft, at: Date.now() })); return true; } catch { return false; }
}
