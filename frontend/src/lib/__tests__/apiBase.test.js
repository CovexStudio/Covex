import { describe, it, expect, afterEach, vi } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, resolve, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

// lib/apiBase.js is the SINGLE place the frontend decides where the backend lives. Every
// backend call routes through apiUrl()/wsUrl(), so a bug here is a bug on every call site.
//
// Two things are pinned:
//   1. the URL builders themselves, including the WS-DIRECT rule (an ABSOLUTE VITE_API_BASE
//      must be targeted directly rather than through the page origin);
//   2. the sweep: no shipped module may hand-roll a '/api/...' string or a
//      `${proto}://${location.host}/api/ws` socket URL any more. That is the invariant that
//      makes VITE_API_BASE actually mean something - a single missed literal silently pins
//      that one call to the page origin.
//
// import.meta.env is frozen per module-eval, so the VITE_API_BASE variants are exercised by
// re-importing the module with vi.stubEnv + vi.resetModules (the same pattern the repo's other
// env-dependent tests use).

const HERE = dirname(fileURLToPath(import.meta.url)); // src/lib/__tests__
const SRC_ROOT = resolve(HERE, '..', '..'); // src

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

async function loadWith(base) {
  vi.resetModules();
  if (base === undefined) vi.stubEnv('VITE_API_BASE', '');
  else vi.stubEnv('VITE_API_BASE', base);
  return import('../apiBase.js');
}

describe('API_BASE default', () => {
  it('defaults to the same-origin /api prefix when VITE_API_BASE is unset', async () => {
    const { API_BASE } = await loadWith(undefined);
    expect(API_BASE).toBe('/api');
  });

  it('strips trailing slashes so no URL ever doubles up', async () => {
    expect((await loadWith('https://api.covex.studio///')).API_BASE).toBe('https://api.covex.studio');
    expect((await loadWith('/backend//')).API_BASE).toBe('/backend');
  });
});

describe('apiUrl: callers pass the BARE backend path', () => {
  it('prefixes the default base', async () => {
    const { apiUrl } = await loadWith(undefined);
    expect(apiUrl('/status')).toBe('/api/status');
    expect(apiUrl('/covenants?limit=1')).toBe('/api/covenants?limit=1');
  });

  it('normalizes a missing or extra leading slash', async () => {
    const { apiUrl } = await loadWith(undefined);
    expect(apiUrl('status')).toBe('/api/status');
    expect(apiUrl('/status')).toBe('/api/status');
    expect(apiUrl('///status')).toBe('/api/status');
  });

  it('returns the base itself for an empty path', async () => {
    const { apiUrl } = await loadWith(undefined);
    expect(apiUrl('')).toBe('/api');
    expect(apiUrl('/')).toBe('/api');
    expect(apiUrl()).toBe('/api');
  });

  it('targets an absolute base directly (no /api in the path)', async () => {
    const { apiUrl } = await loadWith('https://api.covex.studio');
    expect(apiUrl('/status')).toBe('https://api.covex.studio/status');
    expect(apiUrl('status')).toBe('https://api.covex.studio/status');
    // The backend's routes are bare, so the built URL must NOT carry an /api segment.
    expect(apiUrl('/status')).not.toContain('/api/');
  });
});

describe('wsUrl: the WS-DIRECT rule', () => {
  const withLocation = (protocol, host, fn) => {
    const prev = globalThis.location;
    globalThis.location = { protocol, host };
    try { return fn(); } finally {
      if (prev === undefined) delete globalThis.location; else globalThis.location = prev;
    }
  };

  it('relative base: same-origin socket carrying the /api prefix', async () => {
    const { wsUrl } = await loadWith(undefined);
    expect(withLocation('https:', 'covex.studio', () => wsUrl('/ws'))).toBe('wss://covex.studio/api/ws');
    expect(withLocation('http:', 'localhost:5173', () => wsUrl('/ws'))).toBe('ws://localhost:5173/api/ws');
  });

  it('relative base: defaults the path to /ws', async () => {
    const { wsUrl } = await loadWith(undefined);
    expect(withLocation('https:', 'covex.studio', () => wsUrl())).toBe('wss://covex.studio/api/ws');
  });

  it('absolute https base: targets THAT origin directly as wss, never the page origin', async () => {
    const { wsUrl } = await loadWith('https://api.covex.studio');
    const got = withLocation('https:', 'covex.studio', () => wsUrl('/ws'));
    expect(got).toBe('wss://api.covex.studio/ws');
    // The load-bearing half: when an absolute API origin is configured, the socket targets it
    // directly rather than through the page origin.
    expect(got).not.toContain('covex.studio/api');
    expect(got).not.toContain('wss://covex.studio');
  });

  it('absolute http base: targets that origin as ws', async () => {
    const { wsUrl } = await loadWith('http://127.0.0.1:3006');
    expect(withLocation('https:', 'covex.studio', () => wsUrl('/ws'))).toBe('ws://127.0.0.1:3006/ws');
  });

  it('normalizes the socket path the same way apiUrl does', async () => {
    const { wsUrl } = await loadWith('https://api.covex.studio');
    expect(wsUrl('ws')).toBe('wss://api.covex.studio/ws');
    expect(wsUrl('///ws')).toBe('wss://api.covex.studio/ws');
  });
});

// ── The sweep: every backend call really does go through the helpers ─────────────────────
function shippedSources() {
  const out = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const full = join(dir, name);
      if (statSync(full).isDirectory()) {
        if (name === '__tests__') continue;
        walk(full);
        continue;
      }
      if (!/\.(js|jsx|ts|tsx)$/.test(name)) continue;
      if (/\.test\.(js|jsx|ts|tsx)$/.test(name)) continue;
      out.push(full);
    }
  };
  walk(SRC_ROOT);
  return out;
}

const rel = (f) => relative(SRC_ROOT, f).replace(/\\/g, '/');
const FILES = shippedSources();
// apiBase.js itself documents the '/api' default in a string; it is the definition, not a caller.
const SWEEP = FILES.filter((f) => rel(f) !== 'lib/apiBase.js');

describe('no shipped module hand-rolls a backend URL', () => {
  it('sanity: the sweep really enumerates src/ (non-vacuous)', () => {
    const names = FILES.map(rel);
    expect(names).toContain('lib/apiBase.js');
    expect(names).toContain('pages/Explorer.jsx');
    expect(names).toContain('components/WalletContext.jsx');
    expect(FILES.length).toBeGreaterThan(100);
  });

  it('contains no literal "/api/..." request path', () => {
    const offenders = [];
    for (const f of SWEEP) {
      const src = readFileSync(f, 'utf8');
      // Only flag STRING literals (the shapes a fetch/WebSocket call takes), so prose in a
      // comment explaining the old endpoint does not fail the build.
      for (const m of src.matchAll(/(['"`])\/api\/[^'"`\n]*\1/g)) {
        offenders.push(`${rel(f)}: ${m[0]}`);
      }
    }
    expect(offenders, `hand-rolled /api URL(s): ${offenders.join(' | ')}`).toEqual([]);
  });

  it('opens no WebSocket against a hand-built page-origin URL', () => {
    const offenders = [];
    for (const f of SWEEP) {
      const src = readFileSync(f, 'utf8');
      for (const m of src.matchAll(/new WebSocket\(([^)]*)\)/g)) {
        const arg = m[1].trim();
        if (!/^wsUrl\(/.test(arg)) offenders.push(`${rel(f)}: new WebSocket(${arg})`);
      }
    }
    expect(offenders, `WebSocket not built via wsUrl(): ${offenders.join(' | ')}`).toEqual([]);
  });

  it('sanity: the WS sweep sees the real socket call sites (non-vacuous)', () => {
    const wsCallers = SWEEP.filter((f) => /new WebSocket\(/.test(readFileSync(f, 'utf8'))).map(rel);
    // Explorer opens the live-covenant socket. The hero ticker used to be the second caller
    // and was deleted with the component, so this list is deliberately shorter than it was.
    // The point of the check is unchanged: if it ever drops to ZERO the WebSocket assertion
    // above would pass vacuously, so assert a real caller is still being swept.
    expect(wsCallers.length).toBeGreaterThan(0);
    expect(wsCallers).toContain('pages/Explorer.jsx');
  });

  it('the chain reads go through the API base first and keep the public host only as the fallback', () => {
    // Since 2026-09-06 kaspaPublicApi.js asks THIS site's API first (/address/...), and the
    // public indexer survives as the fallback that keeps the recovery path alive when this
    // site is down. Both halves are load-bearing: the same-origin route must be built with
    // apiUrl() (so an absolute VITE_API_BASE deployment still reaches the backend), and the
    // public host must remain a literal (a fallback that has been optimised away is no
    // fallback). The public host is never itself routed through apiUrl().
    const kaspa = readFileSync(join(SRC_ROOT, 'lib', 'kaspaPublicApi.js'), 'utf8');
    expect(kaspa).toContain("mainnet: 'https://api.kaspa.org'");
    expect(kaspa).toContain("wss://api.kaspa.org/borsh");
    expect(kaspa).not.toMatch(/apiUrl\((['"`])[^'"`]*kaspa\.org/);
    expect(kaspa).toMatch(/apiUrl\(`\/address\//);
    // The served-ZK-artifact half of this case went with ZK on 2026-08-12: lib/zk is deleted,
    // so no module fetches /zk/ assets any more. Both halves of this conflict were right
    // about different things - the mainnet-only sweep about kaspaPublicApi, the ZK removal
    // about studioProvers - so the resolution keeps the first and drops the second.
  });
});
