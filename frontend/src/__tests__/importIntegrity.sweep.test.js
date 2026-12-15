import { describe, it, expect, vi } from 'vitest';
import { installBrowserEnvStub } from './helpers/browserEnvStub.js';

// ── IMPORT-INTEGRITY SWEEP ───────────────────────────────────────────────────
//
// Companion to eagerSmoke.render.test.jsx (incident f3923364). The smoke
// oracle catches render-time failures in the eager graph; THIS sweep catches
// module-top-level failures anywhere in src/: a missing import used at module
// scope, a circular-init crash, a bad re-export, a package that cannot load.
// Every production module under src/ is dynamically imported for real - one
// test per module, so a failure names the exact module path.
//
// Boundaries only (no src/ module is mocked):
//   - environment globals come from helpers/browserEnvStub.js (window shell,
//     storage, inert network) - GLOBAL-level stubs, never module mocks;
//   - the ONE package mock below is the WASM loader boundary.

// WASM loader boundary: KasFlowBridge.jsx statically imports
// '@kasflow/wallet-connector/react', which statically pulls
// @kasflow/passkey-wallet -> bare '@onekeyfe/kaspa-wasm' - a wasm-bindgen WEB
// build (fetch-instantiated) that cannot initialize under node (see the note
// in src/lib/multiparty/kaspaAddress.js). Everything else about
// KasFlowBridge (its real module top-level, its real component code) still
// executes. This is the same boundary WalletContext draws in production by
// lazy-loading the bridge.
vi.mock('@kasflow/wallet-connector/react', () => ({
  KaspaWalletProvider: ({ children }) => children,
  kaswareAdapter: () => ({ id: 'kasware-smoke-stub' }),
  useWallet: () => ({ connected: false, address: null }),
}));

installBrowserEnvStub();

// Documented exceptions: modules whose TOP LEVEL is genuinely browser-only.
// Keys are src/-relative paths. Every exception must carry a reason; the
// bookkeeping test below fails if an exception goes stale (file deleted) so
// the list can only shrink or be consciously grown in review.
const EXCEPTIONS = {
  'main.jsx':
    'browser-only bootstrap: calls createRoot(document.getElementById("root")).render(...) at module top level, which requires a real DOM container. Its entire import graph (index.css, App.jsx, ErrorBoundary.jsx) is imported and SSR-rendered by eagerSmoke.render.test.jsx, and the eager walker starts at main.jsx, so its import edges are still verified.',
};

// One loader per production module under src/. import.meta.glob is resolved
// by vite/vitest at transform time, so new modules are swept automatically.
const loaders = import.meta.glob('../**/*.{js,jsx,ts,tsx}');

const srcRel = (key) => key.replace(/^\.\.\//, '');
const isProductionModule = (key) =>
  !key.includes('/__tests__/') && !/\.test\.[cm]?[jt]sx?$/.test(key);

const productionKeys = Object.keys(loaders).filter(isProductionModule).sort();

describe('import-integrity sweep bookkeeping', () => {
  it('sanity: the glob actually sweeps the production tree (non-vacuous)', () => {
    const rels = productionKeys.map(srcRel);
    expect(rels).toContain('App.jsx');
    expect(rels).toContain('main.jsx');
    expect(rels).toContain('components/WalletButton.jsx');
    expect(rels).toContain('pages/Explorer.jsx');
    expect(rels).toContain('lib/redeemer/covenantRedeemer.js');
    expect(rels.length).toBeGreaterThanOrEqual(150);
  });

  it('every exception still exists on disk and carries a reason', () => {
    const rels = new Set(productionKeys.map(srcRel));
    for (const [file, reason] of Object.entries(EXCEPTIONS)) {
      expect(rels.has(file), `stale exception (file gone?): ${file}`).toBe(true);
      expect(String(reason).length, `exception without a real reason: ${file}`).toBeGreaterThan(40);
    }
  });
});

describe('import-integrity sweep: every production src module top-level executes', () => {
  for (const key of productionKeys) {
    const rel = srcRel(key);
    if (Object.prototype.hasOwnProperty.call(EXCEPTIONS, rel)) {
      it.skip(`src/${rel} [documented browser-only exception]`, () => {});
      continue;
    }
    it(`src/${rel}`, async () => {
      // A module whose top level throws (missing import used at module
      // scope, circular init, broken package) rejects here and fails RED
      // with this module's path as the test name.
      const mod = await loaders[key]();
      expect(mod).toBeTruthy();
    }, 30000);
  }
});
