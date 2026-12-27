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

async function readOnce(fetchImpl, url, timeoutMs, signal) {
  const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
  const cancel = () => ctrl?.abort();
  signal?.addEventListener('abort', cancel, { once: true });
  const timer = setTimeout(cancel, timeoutMs);
  try {
    const res = await fetchImpl(url, {
      cache: 'no-store',
      credentials: 'same-origin',
      signal: ctrl?.signal ?? signal,
    });
    const contentType = contentTypeOf(res.headers);
    const body = await res.text().catch(() => '');
    if (ctrl?.signal.aborted) return { ok: false, status: 0, contentType: '', body: '' };
    return { ok: res.ok, status: res.status, contentType, body };
  } catch {
    return { ok: false, status: 0, contentType: '', body: '' };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', cancel);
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

  const { signal } = opts;
  if (signal?.aborted) return { ok: false, reason: 'aborted' };
  const shell = await readOnce(fetchImpl, shellPath, timeoutMs, signal);
  if (signal?.aborted) return { ok: false, reason: 'aborted' };
  if (!isDagShellHtml(shell.status, shell.contentType, shell.body)) {
    return { ok: false, reason: 'shell', status: shell.status, contentType: shell.contentType };
  }
  const api = await readOnce(fetchImpl, apiPath, timeoutMs, signal);
  if (signal?.aborted) return { ok: false, reason: 'aborted' };
  if (!isJsonPayload(api.status, api.contentType, api.body)) {
    return { ok: false, reason: 'api', status: api.status, contentType: api.contentType };
  }
  return { ok: true };
}

// WebKit can reject a newly started read between beforeunload and pagehide,
// while the old document is still visible. Suspend queued and active probes
// together. Leave the visualizer iframe and its independent controls alone.
export function watchDagRelayHealth(probe, onHealthy, host = window) {
  const delays = [4000, 8000, 15000, 30000];
  let attempt = 0, active = null, exitEvent = null;
  let timer = setTimeout(run, delays[0]);

  async function run() {
    if (exitEvent) return;
    const controller = new AbortController();
    active = controller;
    const result = await probe(controller.signal);
    if (controller.signal.aborted) return;
    active = null;
    if (result.ok) {
      dispose();
      onHealthy();
      return;
    }
    attempt = Math.min(attempt + 1, delays.length - 1);
    timer = setTimeout(run, delays[attempt]);
  }

  function cancel() {
    clearTimeout(timer);
    active?.abort();
    active = null;
  }

  function leave(event) {
    exitEvent = event;
    cancel();
    if (event.type === 'beforeunload') {
      host.addEventListener('pointerdown', resume);
      host.addEventListener('keydown', resume);
    }
  }

  function resume(event) {
    if (!exitEvent) return;
    // A dirty editor can prevent navigation after our listener runs. Input
    // alone does not mean a slow navigation stopped. Never resume a page
    // held in the back-forward cache until the browser actually restores it.
    if (event.type !== 'pageshow' &&
        (exitEvent.type !== 'beforeunload' || !exitEvent.defaultPrevented)) return;
    host.removeEventListener('pointerdown', resume);
    host.removeEventListener('keydown', resume);
    exitEvent = null;
    attempt = 0;
    timer = setTimeout(run, delays[0]);
  }

  function dispose() {
    cancel();
    exitEvent = null;
    host.removeEventListener('beforeunload', leave);
    host.removeEventListener('pagehide', leave);
    host.removeEventListener('pageshow', resume);
    host.removeEventListener('pointerdown', resume);
    host.removeEventListener('keydown', resume);
  }

  host.addEventListener('beforeunload', leave);
  host.addEventListener('pagehide', leave);
  host.addEventListener('pageshow', resume);
  return dispose;
}

function looksLikeHtmlJsonError(message) {
  return /Unexpected token\s*['"]?<|is not valid JSON|Failed to execute 'json'/i.test(String(message || ''));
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
      return raw.apply(this, args).then((res) => {
        if (!res || typeof res.json !== 'function') return res;
        const origJson = res.json.bind(res);
        res.json = function guardedJson() {
          const ct = contentTypeOf(res.headers);
          if (!res.ok || /html/i.test(ct)) return Promise.resolve(undefined);
          return origJson().catch(() => undefined);
        };
        return res;
      }).catch(() => undefined);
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
