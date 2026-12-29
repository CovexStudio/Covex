// bridge.js (creator platform, gap 1). The host side of the one postMessage channel between a
// sandboxed creator site and the Covex page. The frame has an opaque origin (its CSP sandboxes
// it), so a message is trusted only when event.source is that frame's window. Every request is
// { cvx: 1, id, method, params }, checked against a fixed list of methods with strict params.
// Nothing here signs or holds a key: wallet methods go to handlers that open the person's own
// wallet (any wallet Covex can connect), which shows its own review and asks the person.

import { plainSpendError } from '../collidedSpend.js';
import { storeKeyProblem, storeValueProblem } from './viewerStore.js';
import { siteKeyProblem, siteValueProblem, SITE_STORE_MAX_VALUE } from './siteStorage.js';
import { DATA_NAME } from './siteData.js';
import { cleanParams } from './siteRoute.js';
import { BOARD_MEASURES, HISTORY_KINDS } from './siteHistory.js';

export const MAX_MESSAGE = 64 * 1024;
/** storage.set and ui.download carry files, so their messages may be larger (runtime stream G3). */
export const MAX_FILE_MESSAGE = SITE_STORE_MAX_VALUE + 64 * 1024;
const BIG = new Set(['storage.set', 'ui.download']);
export const RATE_PER_SECOND = 20;
// A request bigger than one message (a long co-signed spend, for example) travels in pieces:
// { cvx: 1, chunk: { id, i, n }, data: "<a slice of the request as JSON text>" }. The page puts
// the pieces back together, up to 1 MB, and then checks the request like any other.
export const CHUNK_TEXT = 40 * 1024;
export const MAX_CHUNKS = 26;
export const MAX_ASSEMBLED = 1024 * 1024;
export const CHUNKS_PER_SECOND = 60;
export const CHUNK_WAIT_MS = 60000;
const MAX_OPEN_ASSEMBLIES = 4;

const HEX = /^(?:[0-9a-f]{2})*$/i;
const HEX32 = /^[0-9a-f]{64}$/i;
const ADDR = /^kaspa:[a-z0-9]{61,63}$/;
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v, max) => typeof v === 'string' && v.length <= max;
const uint = (v) => Number.isSafeInteger(v) && v >= 0;
const CHAT_ROOM = 'room (1 to 64 characters) and seat (1 to 32)';
const chatRoomOk = (p) => isObj(p) && str(p.room, 64) && p.room.length > 0 && (p.seat === undefined || (str(p.seat, 32) && p.seat.length > 0));

const partialProblem = (v) => ((typeof v === 'string' && v.length > 0 && v.length <= 400 * 1024) || (isObj(v) && typeof v.unsigned === 'string' && v.unsigned.length <= 192 * 1024) || (isObj(v) && HEX32.test(String(v.slot || ''))) ? '' : 'partial');
const labelOk = (v) => typeof v === 'string' && /^[a-z0-9_-]{1,32}$/.test(v);

/** Method name -> params check. Returns '' when fine, else the reason. */
export const METHODS = Object.freeze({
  'chain.tip': () => '',
  'chain.utxos': (p) => (isObj(p) && ADDR.test(String(p.address || '')) ? '' : 'address must be a kaspa: address'),
  'chain.coin': (p) => (isObj(p) && HEX32.test(String(p.covenant_id || '')) ? '' : 'covenant_id must be 64 hex'),
  'chain.tx': (p) => (isObj(p) && HEX32.test(String(p.txid || '')) ? '' : 'txid must be 64 hex'),
  'registry.project': () => '',
  // Companion contracts (their compiled code for the site; Covex follows none of their coins).
  'registry.companions': () => '',
  'registry.instances': (p) => (p === undefined || p === null || (isObj(p) && (p.contract === undefined || str(p.contract, 48))) ? '' : 'contract must be a name'),
  'wallet.address': () => '',
  'store.get': (p) => (isObj(p) && storeKeyProblem(p.key) === '' ? '' : 'a key of 1 to 64 letters, digits, dot, dash, colon or underscore'),
  'store.set': (p) => (isObj(p) && storeKeyProblem(p.key) === '' && storeValueProblem(p.value) === '' ? '' : 'a key and a text value up to 16 KB'),
  'store.delete': (p) => (isObj(p) && storeKeyProblem(p.key) === '' ? '' : 'a key'),
  'store.keys': () => '',
  'net.get': (p) => (isObj(p) && typeof p.path === 'string' && p.path.length <= 400 ? '' : 'path of the public API, up to 400 characters'),
  'wallet.info': () => '',
  'wallet.connect': () => '',
  'session.key': (p) => (isObj(p) && typeof p.label === 'string' && /^[a-z0-9_-]{1,32}$/.test(p.label) && (p.create === undefined || typeof p.create === 'boolean') ? '' : 'label of 1 to 32 lowercase letters, digits, dash or underscore'),
  'session.secret': (p) => (isObj(p) && typeof p.label === 'string' && /^[a-z0-9_-]{1,32}$/.test(p.label) && (p.create === undefined || typeof p.create === 'boolean') ? '' : 'label'),
  'session.reveal': (p) => (isObj(p) && typeof p.label === 'string' && /^[a-z0-9_-]{1,32}$/.test(p.label) ? '' : 'label'),
  'attest.list': (p) => (isObj(p) && typeof p.label === 'string' && /^[a-z0-9_-]{1,32}$/.test(p.label) && (p.prefix === undefined || (typeof p.prefix === 'string' && p.prefix.length <= 120)) ? '' : 'label, prefix'),
  'attest.verify': (p) => (isObj(p) && typeof p.label === 'string' && /^[a-z0-9_-]{1,32}$/.test(p.label) && typeof p.message === 'string' && p.message.length <= 1024 && /^[0-9a-fA-F]{128}$/.test(String(p.signature || '')) ? '' : 'label, message, signature'),
  'steps.due': () => '',
  'steps.run': (p) => (isObj(p) && typeof p.label === 'string' && p.label.length <= 40 && /^[0-9a-fA-F]{64}$/.test(String(p.covenant_id || '')) ? '' : 'label, covenant_id'),
  'session.forget': (p) => (isObj(p) && typeof p.label === 'string' && /^[a-z0-9_-]{1,32}$/.test(p.label) ? '' : 'label'),
  'tx.sign': (p) => (isObj(p) && isObj(p.plan) && Array.isArray(p.plan.inputs) && Array.isArray(p.plan.outputs) ? '' : 'plan with inputs and outputs'),
  // Wallet stream G2: co-signed spends. A partial is a share code or link (text) or the object.
  'tx.partial': (p) => (isObj(p) && isObj(p.plan) && Array.isArray(p.plan.inputs) && Array.isArray(p.plan.outputs) && (p.note === undefined || str(p.note, 280)) && (p.host === undefined || typeof p.host === 'boolean') ? '' : 'plan with inputs and outputs, note up to 280 characters, host true or false'),
  'tx.cosign': (p) => (isObj(p) && partialProblem(p.partial) === '' && (p.host === undefined || typeof p.host === 'boolean') ? '' : 'partial: a share code, link, { slot } or the partial object'),
  'tx.waiting': () => '',
  'wallet.publicKey': () => '',
  'session.signMessage': (p) => (isObj(p) && labelOk(p.label) && typeof p.message === 'string' && p.message.length > 0 && p.message.length <= 8192
    && (p.hash === undefined || ['personal', 'sha256', 'blake2b'].includes(p.hash))
    && (p.scheme === undefined || ['schnorr', 'ecdsa'].includes(p.scheme))
    && (p.encoding === undefined || ['text', 'hex'].includes(p.encoding)) ? '' : 'label, message, hash personal|sha256|blake2b, scheme schnorr|ecdsa, encoding text|hex'),
  'session.publicKey': (p) => (isObj(p) && labelOk(p.label) ? '' : 'label of 1 to 32 lowercase letters, digits, dash or underscore'),
  'tx.status': (p) => (isObj(p) && partialProblem(p.partial) === '' && (p.other === undefined || partialProblem(p.other) === '') ? '' : 'partial and optional other'),
  'tx.complete': (p) => (isObj(p) && partialProblem(p.partial) === '' && (p.check_only === undefined || typeof p.check_only === 'boolean') ? '' : 'partial'),
  // G10: a message for a covenant to check; the wallet hashes it itself.
  'wallet.signMessage': (p) => (isObj(p) && typeof p.message === 'string' && p.message.length > 0 && p.message.length <= 8192
    && (p.hash === undefined || ['personal', 'sha256', 'blake2b'].includes(p.hash))
    && (p.scheme === undefined || ['schnorr', 'ecdsa'].includes(p.scheme))
    && (p.encoding === undefined || ['text', 'hex'].includes(p.encoding)) ? '' : 'message, hash personal|sha256|blake2b, scheme schnorr|ecdsa, encoding text|hex'),
  'tx.send': (p) => (isObj(p) && isObj(p.body) && isObj(p.body.transaction) && (p.check_only === undefined || typeof p.check_only === 'boolean') ? '' : 'body with a transaction'),
  'tx.hint': (p) => (isObj(p) && HEX32.test(String(p.txid || '')) && (p.payload_hex === undefined || (str(p.payload_hex, 120000) && HEX.test(p.payload_hex))) && (p.outputs === undefined || (Array.isArray(p.outputs) && p.outputs.length <= 16 && p.outputs.every((o) => isObj(o) && uint(o.index) && str(o.contract, 48) && str(o.state_hex, 20000) && HEX.test(o.state_hex)))) ? '' : 'txid, outputs or payload_hex'),
  // On-chain chat (chat stream): the Covex page holds the chat key and checks everything.
  'chat.cost': () => '',
  'chat.key': (p) => (chatRoomOk(p) ? '' : CHAT_ROOM),
  'chat.setup': (p) => (chatRoomOk(p) && (p.fund_sompi === undefined || /^[0-9]{1,12}$/.test(String(p.fund_sompi))) ? '' : `${CHAT_ROOM}, fund_sompi`),
  'chat.topup': (p) => (chatRoomOk(p) && (p.sompi === undefined || /^[0-9]{1,12}$/.test(String(p.sompi))) ? '' : `${CHAT_ROOM}, sompi`),
  'chat.sweep': (p) => (chatRoomOk(p) ? '' : CHAT_ROOM),
  'chat.forget': (p) => (chatRoomOk(p) ? '' : CHAT_ROOM),
  'chat.send': (p) => (chatRoomOk(p) && str(p.text, 2000) && (p.to === undefined || HEX32.test(String(p.to))) && (p.to_seat === undefined || str(p.to_seat, 32)) && (p.open === undefined || typeof p.open === 'boolean') && (p.open === true || p.to !== undefined) ? '' : `${CHAT_ROOM}, text and to (a wallet key) or open: true`),
  'chat.read': (p) => (isObj(p) && str(p.room, 64) && p.room.length > 0 && (p.after === undefined || uint(p.after)) && (p.include_muted === undefined || typeof p.include_muted === 'boolean') ? '' : 'room and after'),
  'chat.mute': (p) => (isObj(p) && HEX32.test(String(p.player || '')) && (p.on === undefined || typeof p.on === 'boolean') ? '' : 'player (a wallet key) and on'),
  'chat.muted': () => '',
  'ui.toast': (p) => (isObj(p) && str(p.text, 200) ? '' : 'text up to 200 characters'),
  'ui.copy': (p) => (isObj(p) && str(p.text, 4000) ? '' : 'text up to 4000 characters'),
  'ui.download': (p) => (isObj(p) && str(p.name, 80) && /^[A-Za-z0-9._ -]+$/.test(p.name) && str(p.mime, 60) && DOWNLOAD_MIME.test(p.mime) && str(p.base64, 11_200_000) ? '' : 'name, an allowed type and base64 up to 8 MB'),
  // Runtime stream G3: an outside link opens from the Covex page after the visitor agrees.
  'ui.open': (p) => (isObj(p) && outsideUrl(p.url) ? '' : 'url, an http, https or mailto address up to 2000 characters'),
  // Runtime stream G3: storage of this event in this browser (see siteStorage.js).
  'storage.get': (p) => (isObj(p) && siteKeyProblem(p.key) === '' ? '' : 'a key of 1 to 200 plain characters'),
  'storage.set': (p) => (isObj(p) && siteKeyProblem(p.key) === '' && siteValueProblem(p.value) === '' ? '' : 'a key and a value (text, number, JSON or bytes up to 8 MB)'),
  'storage.delete': (p) => (isObj(p) && siteKeyProblem(p.key) === '' ? '' : 'a key'),
  'storage.keys': () => '',
  'storage.clear': () => '',
  'storage.text': () => '',
  'storage.estimate': () => '',
  'live.state': () => '',
  // live data by name (creator sources from covex-data.json and Covex chain feeds).
  'data.get': (p) => (isObj(p) && typeof p.name === 'string' && DATA_NAME.test(p.name) ? '' : 'name of a data source or chain feed'),
  'data.watch': (p) => (isObj(p) && typeof p.name === 'string' && DATA_NAME.test(p.name) ? '' : 'name of a data source or chain feed'),
  'data.unwatch': (p) => (isObj(p) && typeof p.name === 'string' && DATA_NAME.test(p.name) ? '' : 'name of a data source or chain feed'),
  'data.list': () => '',
  // QR codes, a dialog on the Covex page, and haptics.
  'ui.qr': (p) => (isObj(p) && str(p.text, 600) && p.text.length > 0 && (p.size === undefined || (uint(p.size) && p.size >= 64 && p.size <= 1024)) ? '' : 'text up to 600 characters and size 64 to 1024'),
  'ui.modal': (p) => (isObj(p) && (p.title === undefined || str(p.title, 80)) && str(p.text, 1000) && (p.ok === undefined || str(p.ok, 24)) && (p.cancel === undefined || str(p.cancel, 24)) ? '' : 'title up to 80, text up to 1000, ok and cancel up to 24 characters'),
  'ui.haptic': (p) => (isObj(p) && Array.isArray(p.pattern) && p.pattern.length >= 1 && p.pattern.length <= 10 && p.pattern.every((x) => uint(x) && x <= 1000) ? '' : 'pattern of 1 to 10 times up to 1000 ms'),
  'ui.resize': (p) => (isObj(p) && uint(p.height) && p.height <= 20000 ? '' : 'height in pixels'),
  // Covex info inside the creator's design ( integrated shell). Nothing here can hide the
  // Covex row or Details: the page draws those outside the frame.
  'page.info': () => '',
  'page.share': (p) => (p == null || (isObj(p) && (p.copy === undefined || typeof p.copy === 'boolean')) ? '' : 'copy must be true or false'),
  'page.details': (p) => (p === undefined || p === null || (isObj(p) && (p.part === undefined || p.part === null || ['code', 'rules', 'steps', 'coins', 'history'].includes(p.part))) ? '' : 'part is code, rules, steps, coins or history'),
  'page.theme': (p) => (isObj(p) && Object.keys(p).length <= 12 && Object.values(p).every((v) => (typeof v === 'string' && v.length <= 80) || (Number.isFinite(v) && Math.abs(v) <= 100)) ? '' : 'theme keys bg, surface, text, muted, accent, line, font, radius'),
  'page.layout': (p) => (isObj(p) && (p.layout === undefined || str(p.layout, 20)) && (p.theme === undefined || str(p.theme, 600)) ? '' : 'layout and theme as the meta tags give them'),
  // Multi-page sites (owner 2026-12-09): the pages a site declares, for its own navigation.
  'pages.list': () => '',
  // Increment 2: routing with deep links, and the event's full history.
  'page.params': (p) => { const r = cleanParams(isObj(p) ? p.params : null); return isObj(p) && r.ok && (p.push === undefined || typeof p.push === 'boolean') && (p.top === undefined || typeof p.top === 'boolean') ? '' : (r.problem || 'params as an object'); },
  'page.link': (p) => { const r = cleanParams(isObj(p) ? p.params : null); return isObj(p) && r.ok && (p.page === undefined || p.page === null || str(p.page, 120)) ? '' : (r.problem || 'page and params'); },
  'page.route': () => '',
  'page.back': () => '',
  // CC-111: the event's own Back to Explore control, and the site kit's report of its own Details trigger.
  'page.explore': () => '',
  'page.chrome': (p) => (isObj(p) && typeof p.details === 'boolean' ? '' : 'details true or false'),
  'history.list': (p) => (p === undefined || (isObj(p) && (p.limit === undefined || (uint(p.limit) && p.limit >= 1 && p.limit <= 200)) && (p.before === undefined || (str(p.before, 80) && /^\d+-[0-9a-f]{64}$/.test(p.before))) && (p.address === undefined || str(p.address, 99)) && (p.kind === undefined || HISTORY_KINDS.includes(p.kind))) ? '' : 'limit 1 to 200, before from a previous answer, address, kind start, move or end'),
  'history.stats': () => '',
  'history.leaderboard': (p) => (p === undefined || (isObj(p) && (p.by === undefined || BOARD_MEASURES.includes(p.by)) && (p.limit === undefined || (uint(p.limit) && p.limit >= 1 && p.limit <= 100)) && (p.since === undefined || uint(p.since)) && (p.until === undefined || uint(p.until))) ? '' : 'by received, deposited, moves or spent, limit 1 to 100, since and until in milliseconds'),
});

/** File types a site may save for the visitor (ui.download). */
export const DOWNLOAD_MIME = /^(text\/plain|text\/csv|application\/json|application\/octet-stream|image\/png|image\/jpeg|image\/webp|image\/gif|image\/svg\+xml|video\/webm|video\/mp4|audio\/mpeg|audio\/ogg|audio\/wav|audio\/webm|model\/gltf-binary)$/;

/** A web address a site may offer as a link out: http, https or mailto, no user name or password, up to 2000 characters. '' when it is not one. */
export function outsideUrl(v) {
  if (typeof v !== 'string' || v.length > 2000) return '';
  let u;
  try { u = new URL(v); } catch { return ''; }
  if (u.protocol === 'mailto:') return /^mailto:[^\s<>"]{3,}$/i.test(u.href) ? u.href : '';
  if ((u.protocol !== 'https:' && u.protocol !== 'http:') || u.username || u.password || !u.hostname) return '';
  return u.href;
}

/** Message size, counting bytes of binary values by their length. */
export function messageSize(v, depth = 0) {
  if (depth > 20) return Infinity;
  if (v instanceof ArrayBuffer || ArrayBuffer.isView(v)) return v.byteLength;
  if (typeof v === 'string') return v.length + 2;
  if (v === null || typeof v !== 'object') return 8;
  let n = 2;
  for (const k of Object.keys(v)) { n += k.length + 3 + messageSize(v[k], depth + 1); if (n > MAX_FILE_MESSAGE) return n; }
  return n;
}

/** A site page path: one or more name parts and.html, for example about.html or docs/intro.html. */
export const PAGE_PATH = /^[A-Za-z0-9_-]{1,60}(?:\/[A-Za-z0-9_-]{1,60}){0,3}\.html$/;

/** A site asking the Covex page to open another of its pages: { cvx: 1, page: 'about.html' }. */
export function parsePage(data) {
  if (!isObj(data) || data.cvx !== 1 || data.method !== undefined || typeof data.page !== 'string') return null;
  return PAGE_PATH.test(data.page) ? data.page : null;
}

/** The route values that ride with a page link: { cvx: 1, page, params: { level: '3' } }. {} when none or not valid. */
export function parsePageParams(data) {
  if (!isObj(data) || data.params === undefined) return {};
  const r = cleanParams(data.params);
  return r.ok ? r.params : {};
}

/** The answer of the terminal engine in a Studio preview: { cvx: 1, replOut: id, ok, text }. */
export function parseReplOut(data) {
  if (!isObj(data) || data.cvx !== 1 || data.method !== undefined || typeof data.replOut !== 'string' || data.replOut.length > 64) return null;
  return { id: data.replOut, ok: data.ok === true, text: String(data.text ?? '').slice(0, 8000) };
}

const LOG_LEVELS = new Set(['log', 'info', 'warn', 'error', 'debug']);
/** A console line the site kit forwards: { cvx: 1, log: level, text }. Returns it checked, or null. */
export function parseLog(data) {
  if (!isObj(data) || data.cvx !== 1 || typeof data.log !== 'string' || !LOG_LEVELS.has(data.log)) return null;
  return { level: data.log, text: String(data.text ?? '').slice(0, 2000) };
}

/** Checks one raw message. Returns { ok, request } or { ok: false, id, error }. */
export function parseRequest(data, { max } = {}) {
  let size;
  try { size = messageSize(data); } catch { return { ok: false, id: null, error: 'Message is not JSON.' }; }
  const cap = max ?? (isObj(data) && BIG.has(data.method) ? MAX_FILE_MESSAGE : MAX_MESSAGE);
  // Guard fix 2026-12-16: keep the id, so the site's call is refused with this error instead of
  // waiting for its own timeout because the refusal named no request.
  if (size > cap) return { ok: false, id: isObj(data) && typeof data.id === 'string' && data.id.length <= 64 ? data.id : null, error: 'Message is too large.' };
  if (!isObj(data) || data.cvx !== 1) return { ok: false, id: null, error: 'Not a bridge message.' };
  const id = typeof data.id === 'string' && data.id.length <= 64 ? data.id : null;
  if (!id) return { ok: false, id: null, error: 'Message needs an id.' };
  const check = METHODS[data.method];
  if (!check || !Object.prototype.hasOwnProperty.call(METHODS, data.method)) return { ok: false, id, error: `Unknown method ${String(data.method).slice(0, 40)}.` };
  const why = check(data.params);
  if (why) return { ok: false, id, error: `Bad params for ${data.method}: ${why}.` };
  return { ok: true, request: { id, method: data.method, params: data.params ?? {} } };
}

/**
 * Starts the host. frame: the iframe element. handlers: { [method]: async (params) => result }.
 * Returns stop(). win defaults to window (tests pass a fake).
 */
/** One piece of a long request: { cvx: 1, chunk: { id, i, n }, data }. Returns it checked, or null. */
export function parseChunk(data) {
  if (!isObj(data) || data.cvx !== 1 || !isObj(data.chunk) || data.method !== undefined) return null;
  const { id, i, n } = data.chunk;
  if (typeof id !== 'string' || id.length < 1 || id.length > 64) return null;
  if (!Number.isInteger(n) || n < 2 || n > MAX_CHUNKS || !Number.isInteger(i) || i < 0 || i >= n) return null;
  if (typeof data.data !== 'string' || data.data.length > CHUNK_TEXT + 1024) return null;
  return { id, i, n, text: data.data };
}

/** A site asking the Covex page to show the top of the event: { cvx: 1, view: 'top' }. */
export function parseViewTop(data) {
  return isObj(data) && data.cvx === 1 && data.view === 'top' && data.method === undefined;
}

export function startBridge({ frame, handlers, win = globalThis.window, now = () => Date.now(), onEvent = () => {}, onLog = null, onViewTop = null, onPage = null, onRepl = null }) {
  let stamps = [];
  let chunkStamps = [];
  const assemblies = new Map();
  const inFlight = new Set();
  const finished = new Set();
  let stopped = false;
  const reply = (msg) => {
    if (stopped) return;
    try { frame.contentWindow?.postMessage({ cvx: 1, ...msg }, '*'); } catch { /* frame gone */ }
  };
  const onMessage = async (ev) => {
    if (stopped || !frame.contentWindow || ev.source !== frame.contentWindow) return; // only our frame
    const line = parseLog(ev.data);
    if (line) { if (onLog) onLog(line); return; } // console lines skip the rate count and get no reply
    if (parseViewTop(ev.data)) { if (onViewTop) onViewTop(); return; } // a view change asks for the top, no reply
    const page = parsePage(ev.data);
    if (page) { if (onPage) onPage(page, parsePageParams(ev.data)); return; } // a link to another page of the site, no reply
    const out = parseReplOut(ev.data);
    if (out) { if (onRepl) onRepl(out); return; } // the Studio terminal engine answering, no reply
    if (isObj(ev.data) && ev.data.cvx === 1 && ev.data.method === undefined && (typeof ev.data.page === 'string' || typeof ev.data.replOut === 'string')) return; // malformed side message, ignored
    const t = now();
    let data = ev.data;
    let max;
    const piece = parseChunk(data);
    if (piece) {
      chunkStamps = chunkStamps.filter((s) => t - s < 1000);
      if (chunkStamps.length >= CHUNKS_PER_SECOND) { reply({ id: piece.id, ok: false, error: 'Too many requests. Slow down.' }); return; }
      chunkStamps.push(t);
      for (const [k, a] of assemblies) if (t - a.at > CHUNK_WAIT_MS) assemblies.delete(k);
      let a = assemblies.get(piece.id);
      if (!a) {
        if (assemblies.size >= MAX_OPEN_ASSEMBLIES) assemblies.delete(assemblies.keys().next().value);
        a = { n: piece.n, parts: new Array(piece.n).fill(null), got: 0, size: 0, at: t };
        assemblies.set(piece.id, a);
      }
      if (a.n !== piece.n) { assemblies.delete(piece.id); reply({ id: piece.id, ok: false, error: 'Message pieces do not match.' }); return; }
      if (a.parts[piece.i] === null) { a.parts[piece.i] = piece.text; a.got += 1; a.size += piece.text.length; }
      if (a.size > MAX_ASSEMBLED) { assemblies.delete(piece.id); reply({ id: piece.id, ok: false, error: 'Message is too large.' }); return; }
      if (a.got < a.n) return;
      assemblies.delete(piece.id);
      try { data = JSON.parse(a.parts.join('')); } catch { reply({ id: piece.id, ok: false, error: 'Message is not JSON.' }); return; }
      if (!isObj(data) || data.chunk !== undefined || data.id !== piece.id) { reply({ id: piece.id, ok: false, error: 'Message pieces do not match.' }); return; }
      max = MAX_ASSEMBLED;
    }
    stamps = stamps.filter((s) => t - s < 1000);
    if (stamps.length >= RATE_PER_SECOND) { reply({ id: data?.id ?? null, ok: false, error: 'Too many requests. Slow down.' }); return; }
    stamps.push(t);
    const parsed = parseRequest(data, { max });
    if (!parsed.ok) { reply({ id: parsed.id, ok: false, error: parsed.error }); onEvent({ type: 'refused', error: parsed.error }); return; }
    const { id, method, params } = parsed.request;
    const h = handlers[method];
    if (typeof h !== 'function') { reply({ id, ok: false, error: `${method} is not available here.` }); return; }
    if (inFlight.has(id)) return;
    if (finished.has(id)) {
      reply({ id, ok: false, error: 'Request already completed. Check the event before submitting a new action.' });
      return;
    }
    if (inFlight.size >= 24) {
      reply({ id, ok: false, error: 'Too many requests are pending. Wait a moment and retry.' });
      return;
    }
    inFlight.add(id);
    try {
      const result = await h(params);
      reply({ id, ok: true, result: result ?? null });
    } catch (e) {
      // A spend whose coin someone else took first is refused whole: say so plainly, not in node words.
      const words = plainSpendError(e);
      reply({ id, ok: false, error: String(words).slice(0, 300), ...(words !== String(e?.message || e) || e?.code === 'coin_moved' ? { code: 'coin_moved' } : {}) });
    } finally {
      inFlight.delete(id);
      if (!stopped) {
        finished.add(id);
        if (finished.size > 1024) finished.delete(finished.values().next().value);
      }
    }
  };
  win.addEventListener('message', onMessage);
  const stop = () => {
    stopped = true;
    assemblies.clear();
    finished.clear();
    win.removeEventListener('message', onMessage);
  };
  // Host to site events, for example a wallet that connects or switches. Same channel, no reply.
  stop.emit = (event, data) => { if (stopped) return; try { frame.contentWindow?.postMessage({ cvx: 1, event: String(event).slice(0, 40), data: data ?? null }, '*'); } catch { /* frame gone */ } };
  return stop;
}

// Runtime stream G3: what an event frame may use. Fullscreen, sound that starts on its own and
// game pads only; camera, microphone, location, payment and the rest stay off (the site's own
// policy header turns them off too). Used by the event page and Studio's preview.
export const FRAME_ALLOW = 'fullscreen *; autoplay *; gamepad *';
