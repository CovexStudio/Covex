import { describe, it, expect, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

// THE SERVICE WORKER ANSWERED FOR OTHER PEOPLE'S ORIGINS.
//
// Measured on the live site with the SW in control:
//   fetch('https://<dead-host>/data.json')
//     -> { status: 200, ok: true, type: 'basic', content-type: 'text/html',
//          url: 'https://covex.studio/', body: '<!doctype html>...' }
//
// A cross-origin URL missed the /api/ branch and missed the asset regex, landed in
// the app-shell branch, and its offline fallback handed back Covex's own cached
// index.html. The consequence is not cosmetic: every `if (!res.ok) throw` guard in
// lib/kaspaPublicApi.js became dead code, because res.ok was always true. That file
// is the INDEPENDENT public-node verification path, the one piece of the product
// whose job is to be able to say "we could not reach a node". Under the SW a
// transport outage was reclassified as a JSON parse error, and a Playwright run with
// serviceWorkers blocked logged the honest CORS failures while the SW-controlled run
// logged nothing at all.
//
// This runs the REAL public/sw.js in a sandbox with a fake ServiceWorkerGlobalScope,
// so it grades the shipped file rather than a description of it.

const SW_SOURCE = readFileSync(fileURLToPath(new URL('../../public/sw.js', import.meta.url)), 'utf8');
const ORIGIN = 'https://covex.studio';

/** Load sw.js into a sandbox and return its registered listeners. */
function loadWorker() {
  const listeners = {};
  const caches = {
    open: async () => ({ addAll: async () => {}, put: async () => {} }),
    keys: async () => [],
    delete: async () => true,
    // Nothing is in the cache: the point is what happens when the network fails and
    // there is no cached copy of the request itself.
    match: async () => undefined,
  };
  const sandbox = {
    self: {
      addEventListener: (type, fn) => { listeners[type] = fn; },
      location: new URL(`${ORIGIN}/sw.js`),
      skipWaiting: async () => {},
      clients: { claim: async () => {} },
    },
    caches,
    URL,
    Response: { error: () => ({ __responseError: true }) },
    fetch: async () => { throw new TypeError('Failed to fetch'); },
    console,
  };
  sandbox.self.caches = caches;
  vm.createContext(sandbox);
  vm.runInContext(SW_SOURCE, sandbox);
  return listeners;
}

/** Fire the fetch handler for one request and report what the worker did. */
function handleFetch(listeners, { url, mode = 'no-cors', method = 'GET' }) {
  let responded = null;
  let respondWithCalled = false;
  listeners.fetch({
    request: { url, method, mode },
    respondWith: (p) => {
      respondWithCalled = true;
      responded = p;
      // A real SW request that fails IS a rejected promise (the asset branch has no
      // fallback by design). Mark it handled so the runner does not report the
      // worker's correct behaviour as an unhandled rejection.
      if (p && typeof p.catch === 'function') p.catch(() => {});
    },
  });
  return { respondWithCalled, responded };
}

describe('the service worker never answers for another origin', () => {
  let listeners;
  beforeEach(() => { listeners = loadWorker(); });

  it('registers a fetch handler at all (non-vacuity guard)', () => {
    expect(typeof listeners.fetch).toBe('function');
  });

  it('does not intercept a cross-origin request, so a dead host stays dead', async () => {
    const { respondWithCalled } = handleFetch(listeners, { url: 'https://nonexistent-host.invalid/data.json' });
    expect(respondWithCalled, 'the SW hijacked a cross-origin request').toBe(false);
  });

  it('does not intercept the public Kaspa node, whose !res.ok guard must stay live', async () => {
    const { respondWithCalled } = handleFetch(listeners, {
      url: 'https://api.kaspa.org/addresses/kaspa%3Aqpz/balance',
      mode: 'cors',
    });
    expect(respondWithCalled).toBe(false);
  });

  it('does not intercept a cross-origin URL that merely LOOKS like a local asset', () => {
    // The asset branch keys on pathname only, so a third-party /assets/x.js used to
    // be cached under this origin's cache as if it were ours.
    const { respondWithCalled } = handleFetch(listeners, { url: 'https://other.example/assets/app.js' });
    expect(respondWithCalled).toBe(false);
  });

  it('still handles same-origin requests', () => {
    for (const url of [`${ORIGIN}/assets/app-abc123.js`, `${ORIGIN}/explorer`]) {
      const { respondWithCalled } = handleFetch(listeners, { url, mode: 'navigate' });
      expect(respondWithCalled, `same-origin ${url} was not handled`).toBe(true);
    }
    // covexbot 2026-11-23 v4 (owner t23u): API reads go straight to the network.
    expect(handleFetch(listeners, { url: `${ORIGIN}/api/covenants`, mode: 'cors' }).respondWithCalled).toBe(false);
  });
});

describe('the app shell is a fallback for NAVIGATIONS, never for data', () => {
  let listeners;
  beforeEach(() => { listeners = loadWorker(); });

  it('gives a failed same-origin data request a real error, not the HTML shell', async () => {
    // Answering a JSON/module request with index.html at 200 is the same defect in
    // miniature: the caller parses an HTML document as its own payload.
    const { responded } = handleFetch(listeners, { url: `${ORIGIN}/build-info.json`, mode: 'cors' });
    await expect(responded).resolves.toEqual({ __responseError: true });
  });

  it('falls back to the shell for a navigation, which is what makes the PWA work offline', async () => {
    let shellRequested = false;
    const listeners2 = (() => {
      const captured = {};
      const caches = {
        open: async () => ({ addAll: async () => {}, put: async () => {} }),
        keys: async () => [],
        delete: async () => true,
        match: async (key) => {
          if (key === '/index.html') { shellRequested = true; return { __shell: true }; }
          return undefined;
        },
      };
      const sandbox = {
        self: {
          addEventListener: (type, fn) => { captured[type] = fn; },
          location: new URL(`${ORIGIN}/sw.js`),
          skipWaiting: async () => {},
          clients: { claim: async () => {} },
          caches,
        },
        caches,
        URL,
        Response: { error: () => ({ __responseError: true }) },
        fetch: async () => { throw new TypeError('Failed to fetch'); },
        console,
      };
      vm.createContext(sandbox);
      vm.runInContext(SW_SOURCE, sandbox);
      return captured;
    })();
    const { responded } = handleFetch(listeners2, { url: `${ORIGIN}/explorer`, mode: 'navigate' });
    await expect(responded).resolves.toEqual({ __shell: true });
    expect(shellRequested).toBe(true);
  });

  it('ignores non-GET entirely', () => {
    const { respondWithCalled } = handleFetch(listeners, { url: `${ORIGIN}/api/claim`, method: 'POST' });
    expect(respondWithCalled).toBe(false);
  });
});

describe('the worker is not registered on a dev origin', () => {
  const main = readFileSync(fileURLToPath(new URL('../main.jsx', import.meta.url)), 'utf8');

  it('gates registration on a production build', () => {
    // A dev-origin worker outlives the dev server that installed it and answers
    // Vite's own requests out of cache, which white-screens the dev build with no
    // message: the registration swallows its own errors with .catch(() => {}).
    expect(main).toMatch(/import\.meta\.env\.PROD && 'serviceWorker' in navigator/);
  });

  it('actively unregisters a worker left behind on a dev origin', () => {
    expect(main).toMatch(/getRegistrations\?\.\(\)/);
    expect(main).toMatch(/unregister\(\)/);
  });

  it('does not reload the first visit when a new worker claims the page', () => {
    expect(main).toContain('const hadController = !!navigator.serviceWorker.controller');
    expect(main).toMatch(/if \(!hadController\) return/);
  });
});
