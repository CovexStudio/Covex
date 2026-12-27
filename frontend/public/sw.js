// COVEX Service Worker.
//
// Strategy (fixes the stale-after-deploy bug): the HTML app shell is served
// NETWORK-FIRST so a new deploy is picked up on the very next load (the old SW
// cached index.html stale-while-revalidate, which pinned visitors to outdated
// content-hashed chunk references). Content-hashed /assets/ files are immutable,
// so they are cache-first (instant + offline). Bumping CACHE purges the old one.
//
// NGX-8: include wasm|bin|json so the ~11.5MB kaspa-wasm bundle (and its sidecar
//.bin/.json artifacts) is service-worker cached after the first load instead of
// re-downloaded every visit. Only files under /assets/ match, and Vite content-
// hashes everything there, so caching them cache-first stays immutable-safe;
// /manifest.json lives at the root and is handled by the shell path, not here.
// v8: the shell icons changed from the old cover art to the square mark, so the
// previous generation is dropped rather than left to serve those files.
const CACHE = 'covex-v10';
const ASSET_RE = /^\/assets\/.+\.(?:js|css|woff2?|ttf|png|jpe?g|svg|webp|gif|ico|wasm|bin|json)$/i;

// Static app-shell pieces that make an installed PWA usable offline. These are
// NOT content-hashed, so we refresh them opportunistically (the fetch handler
// still serves /assets/* and index.html with their own strategies). We do NOT
// pre-cache index.html here: it must come fresh so the newest chunk hashes load.
const SHELL = ['/manifest.json', '/covex-logo-192.png', '/covex-logo-512.png', '/covex-icon-512.png', '/apple-touch-icon.png', '/icon.svg'];

// CacheStorage can throw on access as well as reject a request. A missing
// offline copy must not block a worker update or discard a network response.
// Keep lifecycle and network failures outside this storage-only fallback.
async function optionalStorage(operation) {
  try {
    return await operation();
  } catch {
    return undefined;
  }
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    optionalStorage(async () => (await caches.open(CACHE)).addAll(SHELL))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    optionalStorage(() => caches.keys())
      .then((keys = []) => Promise.all(keys
        .filter((key) => /^covex-v\d+$/.test(key) && key !== CACHE)
        .map((key) => optionalStorage(() => caches.delete(key)))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;
  const url = new URL(event.request.url);

  // SAME ORIGIN ONLY. Without this line every cross-origin GET fell through to the
  // app-shell branch below, and its offline fallback answered ANY failed third-party
  // request with Covex's own cached index.html at HTTP 200 / text/html. Measured on
  // the live site: fetch('https://<dead-host>/data.json') resolved with
  // {status: 200, ok: true, body: '<!doctype html>...'}. That silently disabled every
  // `if (!res.ok) throw` guard in lib/kaspaPublicApi.js - the independent public-node
  // verification path, which is exactly the code that must be able to tell a reader
  // "we could not reach a node" - and reclassified transport outages as JSON parse
  // errors. A service worker has no business answering for another origin: let those
  // requests go to the network untouched.
  if (url.origin !== self.location.origin) return;

  // API: never touched by this worker. The
  // browser asks the network directly, so card data is never an old copy.
  if (url.pathname.startsWith('/api/')) return;

  // The hosted wallet, its release guards, offline tools and the DAG
  // document have independent lifecycles. Never use them as app shells.
  if (/^\/(?:wallet|tools|dag|dag-api|ws)(?:\/|$)/.test(url.pathname) ||
      url.pathname === '/release.json' || url.pathname === '/sw.js') return;

  // Scope every lookup to this worker. A quota error must not hide an
  // otherwise successful HTTP response or leave a rejected promise behind.
  const cached = key => optionalStorage(() => caches.match(key, {cacheName:CACHE}));
  const asset = ASSET_RE.test(url.pathname);
  const navigation = event.request.mode === 'navigate';
  let writing;
  const response = (async () => {
    if (asset) {
      const hit = await cached(event.request);
      if (hit) return hit;
    }
    let result;
    try {
      result = await fetch(event.request);
    } catch (error) {
      if (asset) throw error;
      const fallback = await cached(event.request);
      if (fallback) return fallback;
      if (navigation) return (await cached('/index.html')) || Response.error();
      return Response.error();
    }
    if (result.status === 200 && !result.redirected) {
      const mime = (result.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
      // A server-side SPA fallback can return 200 text/html for a missing
      // chunk. Caching that response would break reload even after repair.
      const valid = /\.js$/i.test(url.pathname) ? /^(?:text|application)\/(?:java|ecma)script$/.test(mime)
        : /\.css$/i.test(url.pathname) ? mime === 'text/css' : !!mime && mime !== 'text/html';
      const key = asset ? (valid ? event.request : null) : navigation && mime === 'text/html' ? '/index.html' : null;
      if (key) {
        const copy = result.clone();
        writing = optionalStorage(async () => (await caches.open(CACHE)).put(key,copy));
      }
    }
    return result;
  })();
  event.respondWith(response);
  event.waitUntil?.(response.then(() => writing, () => {}));
});
