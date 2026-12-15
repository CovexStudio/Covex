// netBridge.js (Studio phase 2). A creator site has no network of its own (its sandbox closes
// connect-src), so it reads public Covex and Kaspa data through the Covex page: net.get asks for a
// path under the public Covex API, GET only, a fixed list of read areas, size and time capped.
// The page makes the request, so the site never learns more than the answer.

export const NET_AREAS = Object.freeze([
  'status', 'health', 'covenants', 'covenant-coin', 'covenant', 'events', 'explore', 'address', 'tx', 'transactions',
  'blocks', 'block', 'network', 'info', 'dag', 'platform/projects', 'platform/kinds', 'terminal-config',
]);
export const NET_MAX_BYTES = 2 * 1024 * 1024;
export const NET_TIMEOUT_MS = 15000;

/** Returns '' when the path may be read, else the reason. */
export function netPathProblem(path) {
  const p = String(path ?? '');
  if (!p.startsWith('/') || p.length > 400 || p.includes('..') || p.includes('//') || p.includes('\\') || /[\u0000-\u001f\s#]/.test(p)) return 'path must start with / and name a public read area';
  const clean = p.split('?')[0].replace(/^\/+/, '').toLowerCase();
  const ok = NET_AREAS.some((a) => clean === a || clean.startsWith(`${a}/`));
  if (!ok) return 'that area of the API is not readable from an event';
  if (/^platform\/projects\/[^/]+\/(cover|uploads)|\/(admin|console|sign|broadcast|submit)(\/|$)/.test(clean)) return 'that path is not readable from an event';
  return '';
}

/** Handler for the bridge. fetchImpl and apiUrl are injected so tests need no network. */
export function netHandlers({ apiUrl, fetchImpl = (...a) => fetch(...a) }) {
  return {
    'net.get': async ({ path }) => {
      const why = netPathProblem(path);
      if (why) throw new Error(`net.get: ${why}.`);
      const ctl = typeof AbortController === 'function' ? new AbortController() : null;
      const timer = ctl ? setTimeout(() => ctl.abort(), NET_TIMEOUT_MS) : null;
      try {
        const r = await fetchImpl(apiUrl(path), { method: 'GET', headers: { accept: 'application/json, text/plain' }, credentials: 'omit', redirect: 'error', signal: ctl?.signal });
        const text = await r.text();
        if (text.length > NET_MAX_BYTES) throw new Error('net.get: the answer is larger than 2 MB.');
        let json = null;
        try { json = JSON.parse(text); } catch { /* plain text */ }
        return { status: r.status, ok: r.ok, json, text: json === null ? text : '' };
      } catch (e) {
        if (e?.name === 'AbortError') throw new Error('net.get: no answer in 15 seconds.');
        throw e;
      } finally { if (timer) clearTimeout(timer); }
    },
  };
}
