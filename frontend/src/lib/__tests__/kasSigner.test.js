// kasSigner.test.js
//
// Unit tests for lib/kasSigner.js, the ONE kaspa-wasm bootstrap every signer path routes
// through (see the module header for the outage that motivated it). Pins the load
// contract both consumers depend on:
//   - web-target build (has initSync): fetch the ?url binary, compile, initSync, memoize;
//     the binary is fetched at most ONCE per page.
//   - module without initSync (vitest mocks, auto-init builds): returned as-is, no fetch.
//   - loadKaspaWasm RESOLVES null on failure and never rejects (DevWalletModal + the
//     wasmLoadOutcome helper rely on exactly this), and a later call retries for real.
//   - requireKaspaWasm (the money-path variant) THROWS an honest reason instead.

import { describe, it, expect, vi, beforeEach, afterAll } from 'vitest';

// Mutable knobs the mock + fetch stub read. (The no-initSync module shape lives in the
// sibling kasSigner.noInitHook.test.js: a vi.mock factory's RESULT is cached across
// vi.resetModules(), so one file cannot present both module shapes.)
const state = { initCalls: 0, fetchOk: true, fetchCalls: 0 };

vi.mock('@onekeyfe/kaspa-wasm', () => ({
  marker: 'kaspa-mock',
  initSync: (compiled) => {
    if (!compiled) throw new Error('initSync called without a compiled module');
    state.initCalls += 1;
  },
}));
vi.mock('@onekeyfe/kaspa-wasm/kaspa_bg.wasm.bin?url', () => ({ default: 'test://kaspa_bg.wasm.bin' }));

// Smallest VALID wasm binary (magic + version: an empty module) so the real
// WebAssembly.compile succeeds without stubbing WebAssembly itself.
const EMPTY_WASM = new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]);
const realFetch = globalThis.fetch;
globalThis.fetch = vi.fn(async () => {
  state.fetchCalls += 1;
  if (!state.fetchOk) return { ok: false, status: 404 };
  return { ok: true, arrayBuffer: async () => EMPTY_WASM.buffer };
});
afterAll(() => {
  globalThis.fetch = realFetch;
});

// Fresh module (fresh memo) per test: the loader memoizes at module scope by design.
async function freshSigner() {
  vi.resetModules();
  return import('../kasSigner.js');
}

beforeEach(() => {
  state.initCalls = 0;
  state.fetchOk = true;
  state.fetchCalls = 0;
});

describe('kasSigner.loadKaspaWasm', () => {
  it('initializes the web-target build via fetch + compile + initSync, and memoizes', async () => {
    const { loadKaspaWasm } = await freshSigner();
    const first = await loadKaspaWasm();
    expect(first).not.toBeNull();
    expect(first.marker).toBe('kaspa-mock');
    expect(state.initCalls).toBe(1);
    expect(state.fetchCalls).toBe(1);
    const second = await loadKaspaWasm();
    expect(second).toBe(first);
    // Memoized: no second fetch, no second init.
    expect(state.initCalls).toBe(1);
    expect(state.fetchCalls).toBe(1);
  });

  it('resolves null on failure (never rejects) and a later call retries for real', async () => {
    state.fetchOk = false;
    const { loadKaspaWasm } = await freshSigner();
    await expect(loadKaspaWasm()).resolves.toBeNull();
    // The failed attempt must not poison the memo: fix the world and call again.
    state.fetchOk = true;
    const mod = await loadKaspaWasm();
    expect(mod).not.toBeNull();
    expect(mod.marker).toBe('kaspa-mock');
    expect(state.initCalls).toBe(1);
  });
});

describe('kasSigner.requireKaspaWasm (money-path variant)', () => {
  it('throws an honest reason on failure instead of resolving null', async () => {
    state.fetchOk = false;
    const { requireKaspaWasm } = await freshSigner();
    await expect(requireKaspaWasm()).rejects.toThrow(/Kaspa signer failed to initialize.*404/);
  });

  it('returns the initialized module on success', async () => {
    const { requireKaspaWasm } = await freshSigner();
    const mod = await requireKaspaWasm();
    expect(mod.marker).toBe('kaspa-mock');
    expect(state.initCalls).toBe(1);
  });
});
