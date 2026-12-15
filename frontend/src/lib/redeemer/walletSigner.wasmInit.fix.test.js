// walletSigner.wasmInit.fix.test.js
//
// REGRESSION PIN for the 2026-08-12 production outage: "Wallet could not sign this
// deploy: Cannot read properties of undefined (reading '__wbindgen_add_to_stack_pointer')".
//
// @onekeyfe/kaspa-wasm is a wasm-bindgen "--target web" build: every exported class is
// dead until initSync(compiledModule) has run. walletSigner's deploy path did a bare
// `import('@onekeyfe/kaspa-wasm')` and immediately called `new Transaction(...)`, so any
// browser session that had not ALREADY initialized the wasm elsewhere (i.e. every
// wallet-extension user who never opened the dev-wallet modal) crashed on the first
// deploy click, exactly as the error banner showed.
//
// Unlike the sibling walletSigner.test.js mock (which hands out working classes
// unconditionally), THIS mock is faithful to wasm-bindgen's init discipline: every class
// and function THROWS the real uninitialized-wasm TypeError until initSync has been
// called. Against the pre-fix code the deploy path dies with precisely the production
// error; with the fix (all wasm access routed through lib/kasSigner.js, which fetches,
// compiles and initSync-es the binary first) the same call succeeds. That makes this
// file the executable proof the bug class stays dead.

import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';

// WHAT CHANGED, 2026-08-15. This mock used to define a verifyInputSignature that asserted init
// and counted its calls, and the test asserted that count. The installed @onekeyfe/kaspa-wasm
// exports no such function, so that assertion proved only that the mock had been configured.
// Verification is pure JS now (BIP340 over a locally recomputed digest) and touches no wasm at
// all, so the mock no longer offers one. What this file still proves is the thing it was
// written for and which is still true: signDeployWithWallet builds the transaction it hands the
// wallet out of wasm classes, so it must initialize the wasm first or die with the production
// TypeError. The fixture is now a REAL deploy plan carrying a REAL signature, so the run also
// exercises the real verification on the way through.
//
// ── A wasm-bindgen-faithful mock: dead until initSync ────────────────────────
const wasmState = { inited: false, txBuilt: 0 };
const UNINIT = "Cannot read properties of undefined (reading '__wbindgen_add_to_stack_pointer')";
function assertInited() {
  if (!wasmState.inited) throw new TypeError(UNINIT);
}
vi.mock('@onekeyfe/kaspa-wasm', () => {
  class Transaction {
    constructor(spec) {
      assertInited();
      wasmState.txBuilt += 1;
      Object.assign(this, spec);
    }

    serializeToSafeJSON() {
      assertInited();
      return JSON.stringify(this, (key, v) => {
        if (typeof v === 'bigint') return v.toString();
        if (v instanceof Uint8Array) return Array.from(v);
        return v;
      });
    }
  }
  class ScriptPublicKey {
    constructor(version, script) {
      assertInited();
      this.version = version;
      this.script = script;
    }
  }
  return {
    Transaction,
    ScriptPublicKey,
    SighashType: { All: 'all' },
    // The web-target build's init hook. loadKaspaWasm must call this BEFORE any class.
    initSync: () => {
      wasmState.inited = true;
    },
  };
});
vi.mock('@onekeyfe/kaspa-wasm/kaspa_bg.wasm.bin?url', () => ({ default: 'test://kaspa_bg.wasm.bin' }));

import { signDeployWithWallet } from './walletSigner.js';
import { deployPlanSighashes } from './spendSighash.js';
import {
  DEPLOYER_PRIV, DEPLOYER_XONLY, DEPLOYER_ADDR, REDEEM_HEX, singleInputDeployPlan, deployOpts, signDigests,
} from './__tests__/walletSignerFixtures.js';

// loadKaspaWasm fetches the ?url binary and WebAssembly.compile-s it. Serve the smallest
// VALID wasm binary (magic + version, an empty module) so the real WebAssembly.compile
// succeeds and no global needs stubbing beyond fetch.
const EMPTY_WASM = new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]);
const realFetch = globalThis.fetch;
beforeAll(() => {
  globalThis.fetch = vi.fn(async () => ({ ok: true, arrayBuffer: async () => EMPTY_WASM.buffer }));
});
afterAll(() => {
  globalThis.fetch = realFetch;
});

// ── Single-input deploy fixture, with a REAL key and a REAL signature ────────
const DEPLOY_PLAN = singleInputDeployPlan();
const OPTS = deployOpts(DEPLOY_PLAN);
const SIGS = signDigests(deployPlanSighashes(DEPLOY_PLAN, OPTS), DEPLOYER_PRIV);
// push65 framing a real wallet finalizes into the signatureScript: [0x41, sig64, 0x01].
const SIG_SCRIPT_HEX = `41${SIGS[0].signature_hex}01`;

const PREP = { deploy_plan: DEPLOY_PLAN, signer_xonly: DEPLOYER_XONLY, session_id: 's1' };

const walletProvider = {
  signPskt: async () => JSON.stringify({ inputs: [{ signatureScript: SIG_SCRIPT_HEX }] }),
};

describe('deploy signing initializes the wasm before touching wasm classes', () => {
  it('signDeployWithWallet succeeds on a session where nothing else initialized the wasm', async () => {
    // Pre-fix, this rejects with the production banner's TypeError (UNINIT above) because
    // buildUnsignedDeploy constructed ScriptPublicKey/Transaction off a bare import.
    const res = await signDeployWithWallet(walletProvider, PREP, {
      networkId: 'mainnet',
      intendedRedeemHex: REDEEM_HEX,
      deployerAddress: DEPLOYER_ADDR,
      stakeSompi: DEPLOY_PLAN.outputs[0].value_sompi,
    });
    expect(res.signatures).toEqual(SIGS);
    // The proof of the fix: the init hook ran, and a wasm Transaction was constructed on the
    // initialized wasm rather than throwing the wbindgen TypeError.
    expect(wasmState.inited).toBe(true);
    expect(wasmState.txBuilt).toBeGreaterThan(0);
  });
});
