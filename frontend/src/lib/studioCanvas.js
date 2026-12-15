// Device storage and the layout file for the /studio empty canvas.
import { cleanEntries, claimRedeemHex, claimScriptId, claimTxId, loadClaimSite } from './claimSite.js';
import { loadBuildCompile } from './studioEntries.js';

export const CANVAS_PAGE_KEY = 'covex.studio.canvas.v1';
export const CANVAS_LOCKS_KEY = 'covex.studio.canvas.locks.v1';
export const CANVAS_CODE_KEY = 'covex.studio.canvas.code.v1';

export function readCanvasJson(key, fallback) {
  try {
    const raw = globalThis.localStorage?.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

export function writeCanvasJson(key, value) {
  try {
    globalThis.localStorage?.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

/** The saved page on this device, or a new empty page. */
export function loadCanvasPage() {
  const saved = readCanvasJson(CANVAS_PAGE_KEY, null);
  if (saved && Array.isArray(saved.content)) return { ...saved, root: saved.root || { props: {} } };
  return { content: [], root: { props: {} } };
}

/**
 * Lock rows the tools read: saved locks from this device and the Build compile
 * kept this session. Amounts stay empty. There is no cap on locks.
 */
export function canvasLockRows(ids) {
  const rows = [];
  const compiled = loadBuildCompile();
  for (const id of Array.isArray(ids) ? ids : []) {
    if (rows.some((row) => row.id === id)) continue;
    const site = loadClaimSite(id) || (compiled && compiled.tx === id ? compiled : null);
    if (!site) continue;
    const redeem = claimRedeemHex(site.redeemHex);
    // L1-G1: a claimed lock saved without entries takes them from the Build
    // compile of the same redeem in this tab.
    const sameCompile = compiled && redeem && compiled.redeemHex === redeem ? compiled : null;
    const siteEntries = cleanEntries(site.entries);
    rows.push({
      id: site.tx,
      name: site.name || (sameCompile && sameCompile.name !== 'This compile' ? sameCompile.name : '') || '',
      address: site.address || '',
      script_hash: redeem ? claimScriptId(redeem) : '',
      covenant_id: '',
      amount_kas: null,
      redeem_hex: redeem,
      entries: siteEntries.length ? siteEntries : (sameCompile ? cleanEntries(sameCompile.entries) : []),
      // State names come from the session compile of the same redeem (R1-G11).
      state_fields: compiled && compiled.redeemHex === redeem ? compiled.state?.fields || [] : [],
      state_span: compiled && compiled.redeemHex === redeem ? compiled.state?.span || null : null,
    });
  }
  return rows;
}

// The Code tab's files. Each is plain text the developer wrote; nothing here runs it.
export const CODE_FILE_IDS = Object.freeze(['html', 'css', 'script', 'markdown']);
export const CODE_SCRIPT_LANGS = Object.freeze(['js', 'jsx', 'ts', 'tsx']);
const CODE_FILE_MAX = 512 * 1024;

/**
 * A clean Code tab state. The Code workspace stores { files: { path: text }, entry }.
 * An older layout with { html, css, script, markdown, scriptLang } is kept as is so
 * the workspace can read it. Unknown fields are dropped. Returns null when empty.
 */
export function cleanCanvasCode(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  if (raw.files && typeof raw.files === 'object' && !Array.isArray(raw.files)) {
    const files = {};
    for (const [path, text] of Object.entries(raw.files)) {
      if (typeof path !== 'string' || !path || path.length > 200 || typeof text !== 'string') continue;
      files[path] = text.slice(0, CODE_FILE_MAX);
    }
    if (!Object.keys(files).length) return null;
    const entry = typeof raw.entry === 'string' && files[raw.entry] != null ? raw.entry : Object.keys(files)[0];
    return { files, entry };
  }
  const out = { html: '', css: '', script: '', markdown: '', scriptLang: 'js' };
  let any = false;
  for (const id of CODE_FILE_IDS) {
    if (typeof raw[id] === 'string') { out[id] = raw[id].slice(0, CODE_FILE_MAX); any = true; }
  }
  if (CODE_SCRIPT_LANGS.includes(raw.scriptLang)) out.scriptLang = raw.scriptLang;
  return any ? out : null;
}

/** The layout file Copy page writes. Page, code, and lock ids only, never a key. */
export function canvasLayoutFile(data, lockIds, code, covenants = []) {
  return {
    schema: 'covex.studio.layout.v1',
    note: 'A Covex Studio page. It holds the layout, the code, and the ids of saved locks, never wallet keys.',
    page: data && Array.isArray(data.content) ? data : { content: [], root: { props: {} } },
    code: cleanCanvasCode(code),
    locks: (Array.isArray(lockIds) ? lockIds : []).map((id) => claimTxId(id)).filter(Boolean),
    covenants: cleanCovenantList(covenants),
  };
}


export const CANVAS_LAYOUT_SCHEMA = 'covex.studio.layout.v1';

/**
 * The funded or claimed covenants this browser holds, as Copy page writes them:
 * id, kind, origin, name, redeem, and entries. Never a key or a secret.
 */
export function cleanCovenantList(rows) {
  const out = [];
  for (const row of Array.isArray(rows) ? rows : []) {
    const tx = claimTxId(row?.tx);
    if (!tx || out.some((item) => item.tx === tx)) continue;
    if (row.origin !== 'claim' && row.origin !== 'deploy') continue;
    out.push({
      tx,
      idKind: ['lock', 'script', 'program'].includes(row.idKind) ? row.idKind : 'lock',
      origin: row.origin,
      name: String(row.name || '').slice(0, 80),
      description: String(row.description || '').slice(0, 400),
      redeemHex: typeof row.redeemHex === 'string' ? row.redeemHex.replace(/[^0-9a-f]/gi, '').toLowerCase() : '',
      entries: Array.isArray(row.entries) ? row.entries : [],
    });
  }
  return out;
}

function cleanBlocks(rows, known, depth = 0) {
  if (!Array.isArray(rows) || depth > 8) return [];
  const out = [];
  for (const row of rows) {
    if (!row || typeof row !== 'object' || typeof row.type !== 'string' || !known.has(row.type)) continue;
    const props = row.props && typeof row.props === 'object' && !Array.isArray(row.props) ? row.props : {};
    out.push({ type: row.type, props: { ...props, id: typeof props.id === 'string' && props.id ? props.id : `${row.type}-${out.length}-${depth}` } });
  }
  return out;
}

/**
 * Reads a layout file that Copy page wrote. Returns { page, locks, dropped } or
 * { error }. Blocks whose type is not a Studio block are dropped, never run.
 * Lock ids are kept only as ids; a lock shows only if it is saved on this device.
 * There is no cap on lock ids. The code field is read back as plain text.
 */
export function readCanvasLayoutFile(text, knownTypes = []) {
  let json;
  try {
    json = typeof text === 'string' ? JSON.parse(text) : text;
  } catch {
    return { error: 'This file is not a Covex layout file.' };
  }
  if (!json || typeof json !== 'object' || json.schema !== CANVAS_LAYOUT_SCHEMA || !json.page || !Array.isArray(json.page.content)) {
    return { error: 'This file is not a Covex layout file.' };
  }
  const known = new Set(knownTypes);
  const content = cleanBlocks(json.page.content, known);
  const zones = {};
  if (json.page.zones && typeof json.page.zones === 'object') {
    for (const [zone, rows] of Object.entries(json.page.zones)) {
      if (typeof zone === 'string' && /^[A-Za-z0-9_-]+:[A-Za-z0-9_-]+$/.test(zone)) zones[zone] = cleanBlocks(rows, known, 1);
    }
  }
  const rootProps = json.page.root && typeof json.page.root.props === 'object' && json.page.root.props ? json.page.root.props : {};
  const locks = [];
  for (const id of Array.isArray(json.locks) ? json.locks : []) {
    const clean = claimTxId(id);
    if (clean && !locks.includes(clean)) locks.push(clean);
  }
  const kept = content.length + Object.values(zones).reduce((n, rows) => n + rows.length, 0);
  const total = json.page.content.length + Object.values(json.page.zones || {}).reduce((n, rows) => n + (Array.isArray(rows) ? rows.length : 0), 0);
  return { page: { content, root: { props: { ...rootProps } }, ...(Object.keys(zones).length ? { zones } : {}) }, code: cleanCanvasCode(json.code), locks, covenants: cleanCovenantList(json.covenants), dropped: Math.max(0, total - kept) };
}
