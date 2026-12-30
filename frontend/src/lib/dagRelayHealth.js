// Preflight and fetch-guard for the same-origin Kaspa Graph Inspector relay.
// The upstream bundle calls response.json() with no status or content-type
// check, so a 504 or HTML body becomes an uncaught parse error on the page.
// Nginx is left alone: this module is the frontend's only defence.

export const DAG_SHELL_PATH = '/dag/?theme=dark';
export const DAG_API_HEALTH_PATH = '/dag-api/appConfig';

const DEFAULT_TIMEOUT_MS = 8000;

function contentTypeOf(headers) {
  if (!headers) return '';
  if (typeof headers.get === 'function') return String(headers.get('content-type') || '');
  return String(headers['content-type'] || headers['Content-Type'] || '');
}

export function isErrorHtml(status, contentType, body) {
  if (status >= 400 || status === 0) return true;
  const ct = String(contentType || '').toLowerCase();
  const text = String(body || '');
  if (/error code:\s*\d{3}/i.test(text)) return true;
  if (/Gateway Time-out|504 Gateway|<title>\s*50[024]\b/i.test(text)) return true;
  if (ct.includes('text/html') && /<html[\s>]|<!doctype html/i.test(text) && /50[024]|error code/i.test(text)) return true;
  return false;
}

export function isJsonPayload(status, contentType, body) {
  if (!status || status < 200 || status >= 300) return false;
  const ct = String(contentType || '').toLowerCase();
  if (ct.includes('text/html')) return false;
  const snip = String(body || '').trimStart();
  if (ct.includes('application/json') || ct.includes('+json')) {
    // still parse, in case a gateway labelled an error page as json
  } else if (!(snip.startsWith('{') || snip.startsWith('['))) {
    return false;
  }
  try {
    JSON.parse(String(body || ''));
    return true;
  } catch {
    return false;
  }
}

export function isDagShellHtml(status, contentType, body) {
  if (!status || status < 200 || status >= 300) return false;
  if (isErrorHtml(status, contentType, body)) return false;
  const ct = String(contentType || '').toLowerCase();
  if (ct && !ct.includes('text/html') && !ct.includes('application/xhtml')) return false;
  return String(body || '').trim().length > 0;
}

async function readOnce(fetchImpl, url, timeoutMs) {
  const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = setTimeout(() => { try { ctrl?.abort(); } catch { /* ignore */ } }, timeoutMs);
  try {
    const res = await fetchImpl(url, {
      cache: 'no-store',
      credentials: 'same-origin',
      signal: ctrl ? ctrl.signal : undefined,
    });
    const contentType = contentTypeOf(res.headers);
    const body = await res.text().catch(() => '');
    return { ok: res.ok, status: res.status, contentType, body };
  } catch {
    return { ok: false, status: 0, contentType: '', body: '' };
  } finally {
    clearTimeout(timer);
  }
}

export async function probeDagRelay(opts = {}) {
  const fetchImpl = opts.fetchImpl
    || (typeof fetch === 'function' ? fetch.bind(globalThis) : null);
  if (!fetchImpl) return { ok: false, reason: 'no-fetch' };
  const theme = opts.theme === 'light' ? 'light' : 'dark';
  const shellPath = opts.shellPath || `/dag/?theme=${theme}`;
  const apiPath = opts.apiPath || DAG_API_HEALTH_PATH;
  const timeoutMs = opts.timeoutMs || DEFAULT_TIMEOUT_MS;

  const shell = await readOnce(fetchImpl, shellPath, timeoutMs);
  if (!isDagShellHtml(shell.status, shell.contentType, shell.body)) {
    return { ok: false, reason: 'shell', status: shell.status, contentType: shell.contentType };
  }
  // CC-115: the DAG frame already read appConfig when it started. When that read succeeded
  // recently, the health check uses it instead of asking the relay a second time.
  const seen = opts.fetchImpl ? null : recentDagAppConfig(apiPath);
  const api = seen || await readOnce(fetchImpl, apiPath, timeoutMs);
  if (!isJsonPayload(api.status, api.contentType, api.body)) {
    return { ok: false, reason: 'api', status: api.status, contentType: api.contentType };
  }
  return { ok: true };
}

function looksLikeHtmlJsonError(message) {
  return /Unexpected token\s*['"]?<|is not valid JSON|Failed to execute 'json'/i.test(String(message || ''));
}

// CC-114: the relayed DAG app asks for /dag-api/head?heightDifference=NaN once at startup,
// before its timeline is measured. That request is never sent: the value is replaced with a finite
// number before the request leaves, and the app's next poll uses its own measured number. Identical DAG reads that repeat
// within a short window share one network request, which lowers bursts against the rate limit.
export const DAG_DEDUPE_MS = 700;
const dagRecent = new Map();

function dagUrlOf(input) {
  if (typeof input === 'string') return input;
  if (input && typeof input === 'object') {
    if (typeof input.url === 'string') return input.url;
    if (typeof input.href === 'string') return input.href;
  }
  return '';
}

export function badHeightDifference(url) {
  const m = /[?&]heightDifference=([^&#]*)/.exec(String(url || ''));
  if (!m) return false;
  let v = m[1];
  try { v = decodeURIComponent(v); } catch { /* keep raw */ }
  if (/^(nan|undefined|null|infinity|-infinity)$/i.test(v.trim())) return true;
  return v.trim() !== '' && !Number.isFinite(Number(v));
}

function fallbackHeight(w) {
  try {
    const width = Number(w && (w.innerWidth || (w.document && w.document.documentElement && w.document.documentElement.clientWidth)));
    if (Number.isFinite(width) && width > 0) return Math.max(4, Math.min(40, Math.ceil(width / 80)));
  } catch { /* use the default */ }
  return 12;
}

/** Returns the args to send. A heightDifference that is not a finite number is replaced, never sent. */
export function safeDagArgs(args, w) {
  const input = args[0];
  const url = dagUrlOf(input);
  if (!/\/dag-api\//.test(url) || !badHeightDifference(url)) return args;
  const next = url.replace(/([?&]heightDifference=)[^&#]*/, (all, pre) => pre + String(fallbackHeight(w)));
  if (typeof input === 'string') return [next, ...args.slice(1)];
  if (typeof Request === 'function' && input instanceof Request) return [new Request(next, input), ...args.slice(1)];
  return [next, ...args.slice(1)];
}

// CC-115: the last good appConfig answer read by the DAG frame, kept for a short while.
export const DAG_APP_CONFIG_REUSE_MS = 60000;
let dagAppConfigSeen = null;

function isAppConfigUrl(url) {
  return /\/dag-api\/appConfig(?:[?#]|$)/.test(String(url || ''));
}

function rememberDagAppConfig(url, promise) {
  if (!isAppConfigUrl(url) || !promise || typeof promise.then !== 'function') return;
  promise.then(async (res) => {
    try {
      if (!res || !res.ok || typeof res.clone !== 'function') return;
      const copy = res.clone();
      const body = await copy.text();
      const contentType = contentTypeOf(copy.headers);
      if (isJsonPayload(copy.status, contentType, body)) dagAppConfigSeen = { at: Date.now(), ok: true, status: copy.status, contentType, body };
    } catch { /* the health check reads it itself */ }
  }, () => {});
}

export function recentDagAppConfig(apiPath = DAG_API_HEALTH_PATH, now = Date.now()) {
  if (!isAppConfigUrl(apiPath) || !dagAppConfigSeen) return null;
  if (now - dagAppConfigSeen.at > DAG_APP_CONFIG_REUSE_MS) return null;
  return { ...dagAppConfigSeen };
}

export function forgetDagAppConfig() { dagAppConfigSeen = null; }

function copyDagResponse(res) {
  try { return res && typeof res.clone === 'function' ? res.clone() : res; } catch { return res; }
}

function dagDedupeKey(args) {
  const url = dagUrlOf(args[0]);
  if (!/\/dag-api\//.test(url)) return '';
  const init = args[1];
  const method = String((init && init.method) || (args[0] && typeof args[0] === 'object' && args[0].method) || 'GET').toUpperCase();
  if (method !== 'GET') return '';
  return url;
}

function guardDagResponse(res) {
  if (!res || typeof res.json !== 'function') return res;
  const origJson = res.json.bind(res);
  res.json = function guardedJson() {
    const ct = contentTypeOf(res.headers);
    if (!res.ok || /html/i.test(ct)) return Promise.resolve(undefined);
    return origJson().catch(() => undefined);
  };
  return res;
}

/** Wrap window.fetch so.json() on a non-JSON or failed response resolves quietly. */
export function guardDagFrameFetch(iframe) {
  try {
    const w = iframe && iframe.contentWindow;
    if (!w || w.__cvxDagFetchGuarded) return false;
    const raw = w.fetch;
    if (typeof raw !== 'function') return false;
    w.__cvxDagFetchGuarded = true;
    w.fetch = function guardedFetch(...args) {
      const fixed = safeDagArgs(args, w);
      const key = dagDedupeKey(fixed);
      if (key) {
        const hit = dagRecent.get(key);
        const now = Date.now();
        if (hit && now - hit.at < DAG_DEDUPE_MS) return hit.promise.then(copyDagResponse).then(guardDagResponse).catch(() => undefined);
        const promise = raw.apply(this, fixed);
        rememberDagAppConfig(key, promise);
        dagRecent.set(key, { at: now, promise });
        promise.catch(() => { if (dagRecent.get(key)?.promise === promise) dagRecent.delete(key); });
        if (dagRecent.size > 40) { for (const [k, v] of dagRecent) { if (now - v.at >= DAG_DEDUPE_MS) dagRecent.delete(k); } }
        return promise.then(copyDagResponse).then(guardDagResponse).catch(() => undefined);
      }
      return raw.apply(this, fixed).then(guardDagResponse).catch(() => undefined);
    };
    if (typeof w.addEventListener === 'function') {
      w.addEventListener('unhandledrejection', (event) => {
        const msg = event && event.reason && (event.reason.message || event.reason);
        if (looksLikeHtmlJsonError(msg)) {
          try { event.preventDefault(); } catch { /* ignore */ }
          try { event.stopPropagation(); } catch { /* ignore */ }
        }
      });
    }
    return true;
  } catch {
    return false;
  }
}

/** Poll until the frame window exists, then wrap fetch, and wrap again on load. */
export function watchAndGuardDagFrame(iframe) {
  if (!iframe) return () => {};
  let stopped = false;
  const tick = () => { if (!stopped) guardDagFrameFetch(iframe); };
  tick();
  const id = setInterval(tick, 25);
  const onLoad = () => tick();
  try { iframe.addEventListener('load', onLoad); } catch { /* ignore */ }
  return () => {
    stopped = true;
    clearInterval(id);
    try { iframe.removeEventListener('load', onLoad); } catch { /* ignore */ }
  };
}
