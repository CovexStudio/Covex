import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, basename } from 'node:path';

// PERF pin (initial-bundle honesty): the ~15.5MB vendor-kaspa-wasm chunk must
// never be statically reachable from the eager entry graph (main.jsx -> App.jsx
// -> WalletContext.jsx). Two static edges used to force it eager:
//   1. WalletContext's top-level `import wasmBinaryUrl from
//      '@onekeyfe/kaspa-wasm/kaspa_bg.wasm.bin?url'` - the tiny ?url stub lives
//      in node_modules/@onekeyfe, so vite.config's manualChunks assigns it to
//      the vendor-kaspa-wasm chunk, and a static import of ANY module in that
//      chunk makes the browser fetch the whole 15.5MB on first paint.
//   2. WalletContext's top-level import of '@kasflow/wallet-connector/react',
//      which statically pulls @kasflow/passkey-wallet -> bare
//      '@onekeyfe/kaspa-wasm' (the 15MB wasm-bindgen glue itself).
// The fix routes ALL kaspa-wasm access through dynamic import() and quarantines
// the @kasflow static import in KasFlowBridge.jsx, which is only ever loaded via
// React.lazy when a KasWare connect actually wants the kasflow mirror. Since
// 2026-08-12 the dynamic imports live in lib/kasSigner.js (the ONE wasm
// bootstrap; WalletContext re-exports its loadKaspaWasm), and a second
// discipline is pinned alongside the first: kasSigner.js is the ONLY production
// module allowed to import '@onekeyfe/kaspa-wasm' even DYNAMICALLY, because a
// bare dynamic import elsewhere hands back an UNINITIALIZED wasm-bindgen module
// (the "__wbindgen_add_to_stack_pointer" wallet-signing outage). Following the
// read-the-source precedent of WalletContext.connectContract.fix.test.js (no
// jsdom in this repo), these tests pin the source-level import discipline so
// neither failure mode can silently return.

const HERE = fileURLToPath(new URL('.', import.meta.url));
const SRC_ROOT = join(HERE, '..', '..');

const ctxSrc = readFileSync(join(SRC_ROOT, 'components', 'WalletContext.jsx'), 'utf8');

// Matches a STATIC import of the specifier (`import ... from '<spec>...'` or a
// bare side-effect `import '<spec>...'`). A dynamic `import('<spec>')` call
// deliberately does NOT match: dynamic imports are the fix, not the bug.
function staticImportRe(spec) {
  const esc = spec.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(
    String.raw`(^|\n)\s*import[^;()]*?from\s*['"]${esc}` +
    '|' +
    String.raw`(^|\n)\s*import\s*['"]${esc}`
  );
}

// Recursively list every non-test source file under src/ (the eager-candidate
// production graph). Test files and __tests__ dirs are excluded: they may
// import anything (vitest mocks the heavy modules).
function listSourceFiles(dir) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === '__tests__') continue;
      out.push(...listSourceFiles(p));
    } else if (/\.(js|jsx)$/.test(entry.name) && !/\.test\./.test(entry.name)) {
      out.push(p);
    }
  }
  return out;
}

describe('vendor-kaspa-wasm stays out of the eager entry graph', () => {
  it('WalletContext has NO static import of @onekeyfe/kaspa-wasm (incl. the ?url binary stub)', () => {
    expect(ctxSrc).not.toMatch(staticImportRe('@onekeyfe/kaspa-wasm'));
  });

  it('WalletContext has NO static import of @kasflow (it pulls the 15MB wasm glue transitively)', () => {
    expect(ctxSrc).not.toMatch(staticImportRe('@kasflow/'));
  });

  it('WalletContext loads walletSigner only when a covenant is signed', () => {
    expect(ctxSrc).not.toMatch(staticImportRe('../lib/redeemer/walletSigner'));
    expect(ctxSrc).toContain("import('../lib/redeemer/walletSigner.js')");
  });

  it('kasSigner (the one wasm bootstrap) reaches the wasm module dynamically (the lazy path stays real)', () => {
    const signerSrc = readFileSync(join(SRC_ROOT, 'lib', 'kasSigner.js'), 'utf8');
    expect(signerSrc).toContain("import('@onekeyfe/kaspa-wasm')");
    // The wasm binary URL is resolved inside loadKaspaWasm, not at module top level.
    expect(signerSrc).toContain("import('@onekeyfe/kaspa-wasm/kaspa_bg.wasm.bin?url')");
    // And the initialization is real: the fetched binary is compiled and initSync-ed.
    expect(signerSrc).toContain('initSync(');
  });

  it('lib/kasSigner.js is the ONLY production module that imports @onekeyfe/kaspa-wasm, even dynamically', () => {
    // A dynamic import('@onekeyfe/kaspa-wasm') OUTSIDE kasSigner hands back an uninitialized
    // wasm-bindgen module whenever nothing initialized the wasm first: that is exactly the
    // "Cannot read properties of undefined (reading '__wbindgen_add_to_stack_pointer')"
    // wallet-extension signing outage of 2026-08-12. KasFlowBridge.jsx keeps its quarantined
    // STATIC import (the @kasflow packages manage their own wasm); everything of ours must go
    // through the kasSigner bootstrap.
    const dynamicWasmImportRe = /import\(\s*['"]@onekeyfe\/kaspa-wasm/;
    const offenders = [];
    for (const file of listSourceFiles(SRC_ROOT)) {
      const name = basename(file);
      if (name === 'kasSigner.js' || name === 'KasFlowBridge.jsx') continue;
      const src = readFileSync(file, 'utf8');
      if (dynamicWasmImportRe.test(src)) offenders.push(file);
    }
    expect(offenders, `bare kaspa-wasm import (bypasses the kasSigner init) in: ${offenders.join(', ')}`).toEqual([]);
  });

  it('the kasflow mirror is mounted only through React.lazy(() => import(KasFlowBridge))', () => {
    expect(ctxSrc).toMatch(/lazy\(\(\) => import\('\.\/KasFlowBridge/);
  });

  it('KasFlowBridge.jsx exists and quarantines the static @kasflow import', () => {
    const bridgeSrc = readFileSync(join(SRC_ROOT, 'components', 'KasFlowBridge.jsx'), 'utf8');
    expect(bridgeSrc).toMatch(staticImportRe('@kasflow/wallet-connector/react'));
  });

  it('no production module outside KasFlowBridge statically imports @onekeyfe/kaspa-wasm or @kasflow', () => {
    const offenders = [];
    for (const file of listSourceFiles(SRC_ROOT)) {
      if (basename(file) === 'KasFlowBridge.jsx') continue;
      const src = readFileSync(file, 'utf8');
      if (staticImportRe('@onekeyfe/kaspa-wasm').test(src) || staticImportRe('@kasflow/').test(src)) {
        offenders.push(file);
      }
    }
    expect(offenders, `static kaspa-wasm/kasflow import leaked into: ${offenders.join(', ')}`).toEqual([]);
  });

  it('no production module statically imports KasFlowBridge (dynamic-only boundary)', () => {
    const offenders = [];
    for (const file of listSourceFiles(SRC_ROOT)) {
      const src = readFileSync(file, 'utf8');
      if (staticImportRe('./KasFlowBridge').test(src)) offenders.push(file);
    }
    expect(offenders, `static KasFlowBridge import in: ${offenders.join(', ')}`).toEqual([]);
  });
});
