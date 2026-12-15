import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// Fix 6 (W1 batch): a kaspa-wasm load failure previously left DevWalletModal
// on "Loading WASM..." forever - loadKaspaWasm() RESOLVES null on failure, and
// the modal's `.then(() => setIsWasmReady(true))` even declared readiness on
// that null. The fix maps the load result through the pure wasmLoadOutcome
// helper (behavior tested in src/lib/__tests__/walletProviderCore.test.js),
// stores an honest wasmError state, renders it with a Retry action, and gates
// the spinner so it can no longer spin forever.
//
// The modal's states are only reachable through client effects (no jsdom in
// this repo, by design), so these are source-level pins in the established
// read-the-source style.

const devSrc = readFileSync(fileURLToPath(new URL('../DevWalletModal.jsx', import.meta.url)), 'utf8');

describe('DevWalletModal WASM load failure surfacing', () => {
  it('no longer declares WASM ready unconditionally (the null-module lie)', () => {
    expect(devSrc).not.toContain('.then(() => setIsWasmReady(true))');
  });

  it('maps the load result through the tested wasmLoadOutcome helper', () => {
    expect(devSrc).toContain('wasmLoadOutcome(');
  });

  it('tracks and renders an honest wasmError state', () => {
    expect(devSrc).toContain('setWasmError');
    expect(devSrc).toContain('{wasmError}');
  });

  it('offers a Retry action that re-attempts the existing loader (no new deps)', () => {
    expect(devSrc).toContain('Retry loading WASM');
    expect(devSrc).toMatch(/attemptWasmLoad/);
  });

  it('gates the "Loading WASM..." spinner behind the absence of an error', () => {
    expect(devSrc).toContain('!isWasmReady && !wasmError && !isConnected');
  });
});
