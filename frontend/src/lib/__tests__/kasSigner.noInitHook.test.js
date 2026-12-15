// kasSigner.noInitHook.test.js
//
// The one kasSigner scenario that needs a DIFFERENT module shape than the sibling
// kasSigner.test.js: a kaspa-wasm module WITHOUT an initSync hook (every vitest mock in
// this repo, or a bundler-target build that auto-instantiates on import) is returned
// as-is - no binary fetch, no init. Lives in its own file because a vi.mock factory's
// result is cached across vi.resetModules(), so one file cannot present both shapes.

import { describe, it, expect, vi, afterAll } from 'vitest';

vi.mock('@onekeyfe/kaspa-wasm', () => ({ marker: 'no-init-hook-mock' }));

const realFetch = globalThis.fetch;
const fetchSpy = vi.fn(async () => ({ ok: true, arrayBuffer: async () => new ArrayBuffer(0) }));
globalThis.fetch = fetchSpy;
afterAll(() => {
  globalThis.fetch = realFetch;
});

describe('kasSigner with a module that has no initSync hook', () => {
  it('returns the module as-is: no binary fetch, no init attempt', async () => {
    const { loadKaspaWasm, requireKaspaWasm } = await import('../kasSigner.js');
    const mod = await loadKaspaWasm();
    expect(mod).not.toBeNull();
    expect(mod.marker).toBe('no-init-hook-mock');
    expect(fetchSpy).not.toHaveBeenCalled();
    // The strict variant agrees.
    await expect(requireKaspaWasm()).resolves.toBe(mod);
  });
});
