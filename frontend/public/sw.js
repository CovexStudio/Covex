// COVEX Service Worker.
//
// Strategy (fixes the stale-after-deploy bug): the HTML app shell is served
// NETWORK-FIRST so a new deploy is picked up on the very next load (the old SW
// cached index.html stale-while-revalidate, which pinned visitors to outdated
// content-hashed chunk references). Content-hashed /assets/ files are immutable,
// so they are cache-first (instant + offline). Bumping CACHE purges the old one.
//
// NGX-8: include wasm|bin|json so the ~11.5MB kaspa-wasm bundle (and its sidecar
// .bin/.json artifacts) is service-worker cached after the first load instead of
// re-downloaded every visit. Only files under /assets/ match, and Vite content-
// hashes everything there, so caching them cache-first stays immutable-safe;
// /manifest.json lives at the root and is handled by the shell path, not here.
// v8: the shell icons changed from the old cover art to the square mark, so the
// previous generation is dropped rather than left to serve those files.
const CACHE = 'covex-v9';
const ASSET_RE = /\/assets\/.+\.(?:js|css|woff2?|ttf|png|jpe?g|svg|webp|gif|ico|wasm|bin|json)$/i;

// Static app-shell pieces that make an installed PWA usable offline. These are
// NOT content-hashed, so we refresh them opportunistically (the fetch handler
// still serves /assets/* and index.html with their own strategies). We do NOT
// pre-cache index.html here: it must come fresh so the newest chunk hashes load.
const SHELL = ['/manifest.json', '/covex-logo-192.png', '/covex-logo-512.png', '/covex-icon-512.png', '/apple-touch-icon.png', '/icon.svg'];

self.addEventListener('install', (event) => {
  // Pre-cache the install shell so an Add-to-Home-Screen launch works offline.
  event.waitUntil(
    caches.open(CACHE)
      .then((c) => c.addAll(SHELL).catch(() => {})) // tolerate a missing asset
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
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

  // Immutable content-hashed assets: cache-first, then network+store on a miss.
  if (ASSET_RE.test(url.pathname)) {
    event.respondWith(
      caches.match(event.request).then((cached) =>
        cached ||
        fetch(event.request).then((res) => {
          if (res && res.status === 200) {
            const clone = res.clone();
            caches.open(CACHE).then((c) => c.put(event.request, clone));
          }
          return res;
        })
      )
    );
    return;
  }

  // App shell / navigations: NETWORK-FIRST so deploys are picked up immediately;
  // keep a cached copy only as an offline fallback.
  //
  // THE INDEX.HTML FALLBACK IS FOR NAVIGATIONS ONLY. Handing the app shell to a
  // failed non-navigation request (a module script, a JSON file, an .address file
  // read with ?raw) turns a transport failure into an HTML body that the caller
  // parses as its own payload - a 200 that means nothing arrived. Those get the
  // honest network error instead, which is what the caller's error handling was
  // written against.
  event.respondWith(
    fetch(event.request)
      .then((res) => {
        if (res && res.status === 200 && event.request.mode === 'navigate') {
          const clone = res.clone();
          caches.open(CACHE).then((c) => c.put('/index.html', clone));
        }
        return res;
      })
      .catch(() => caches.match(event.request).then((cached) => {
        if (cached) return cached;
        if (event.request.mode === 'navigate') {
          return caches.match('/index.html').then((shell) => shell || Response.error());
        }
        return Response.error();
      }))
  );
});
