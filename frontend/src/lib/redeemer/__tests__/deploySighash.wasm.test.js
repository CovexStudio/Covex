// deploySighash.wasm.test.js - the independent cross-check for the MULTI-INPUT,
// MULTI-OUTPUT deploy funding-transaction digest.
//
// WHY THIS FILE EXISTS. deployPlanSighashes is what now decides whether a deploy signature is
// submitted or refused. If its construction were wrong in any way the two committed
// single-input goldens cannot see - the concatenation ORDER of the per-transaction sub-hashes
// across several inputs, the outputs sub-hash across several outputs, the byte order of a
// non-palindromic txid, the little-endian outpoint index - then every HONEST deploy would be
// refused and the fix would have traded a broken button for a broken deploy.
//
// So this does not grade the calculator against itself. It builds the funding transaction with
// the REAL @onekeyfe/kaspa-wasm (loaded exactly the way spendSighash.wasm.test.js loads it),
// asks the real signer to sign each input, and recovers the digest the wasm actually committed
// via the schnorr.verify trick proven in sighash_parity.test.js: a candidate 32-byte hash H is
// the message that was signed iff schnorr.verify(sig, H, xonly) is true.
//
// ONE DELIBERATE DIFFERENCE. This wasm build is pre-activation: for a NATIVE-subnetwork
// transaction it folds payload_hash = ZERO_HASH even when the payload is not empty (proven in
// wasmNativePayloadRule.test.js). A deploy payload is never empty, so the digest the wasm
// commits is the PRE-ACTIVATION one, which is exactly what deployPlanPreActivationSighashes
// computes and what the refusal diagnostic uses. Every other term in the digest is identical
// between the two, so this pins the whole construction except the payload term - and the
// payload term is already pinned byte-for-byte against the backend Rust golden
// (d4eeaa04...21b3) in spendSighash.test.js.

import { describe, it, expect, beforeAll, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { schnorr } from '@noble/curves/secp256k1';
import { initSync } from '@onekeyfe/kaspa-wasm/kaspa.js';
import * as kaspa from '@onekeyfe/kaspa-wasm/kaspa.js';

// The app imports the bare specifier (lazy, inside the kasSigner bootstrap); alias it to the
// SAME namespace this test initializes, so buildUnsignedDeploy runs against the real wasm.
vi.mock('@onekeyfe/kaspa-wasm', async () => await import('@onekeyfe/kaspa-wasm/kaspa.js'));

import { buildUnsignedDeploy } from '../walletSigner.js';
import { deployPlanSighashes, deployPlanPreActivationSighashes } from '../spendSighash.js';
import { bytesToHex, normalizeWasmSignature, hexToBytes } from '../covenantRedeemer.js';
import {
  DEPLOYER_PRIV, DEPLOYER_XONLY, deployPlan, deployOpts, INPUT_0_TXID, INPUT_1_TXID,
} from './walletSignerFixtures.js';

beforeAll(() => {
  const wasmPath = fileURLToPath(new URL('../../../../node_modules/@onekeyfe/kaspa-wasm/kaspa_bg.wasm.bin', import.meta.url));
  initSync({ module: new Uint8Array(readFileSync(wasmPath)) });
});

// Recover the digest the wasm signed for `idx`: sign with the real signer, then test the
// candidate. schnorr.verify is true for exactly one 32-byte message, so a true verdict IS the
// proof that our recomputed digest is the wasm's own.
function wasmSignatureFor(tx, idx) {
  const pk = new kaspa.PrivateKey(DEPLOYER_PRIV);
  try {
    const raw = kaspa.createInputSignature(tx, idx, pk, kaspa.SighashType.All);
    const bytes = typeof raw === 'string' ? hexToBytes(raw) : new Uint8Array(raw);
    return bytesToHex(normalizeWasmSignature(bytes));
  } finally {
    if (typeof pk.free === 'function') pk.free();
  }
}

describe('the multi-input deploy digest matches what the real Kaspa signer commits', () => {
  const PLAN = deployPlan();
  const OPTS = deployOpts(PLAN);

  it('the fixture is genuinely two inputs, two outputs, distinct non-palindromic txids', () => {
    // If any of this collapsed to one input or a repeated-byte txid, the assertions below
    // would stop distinguishing the orderings they exist to pin.
    expect(PLAN.inputs).toHaveLength(2);
    expect(PLAN.outputs).toHaveLength(2);
    expect(INPUT_0_TXID).not.toBe(INPUT_1_TXID);
    for (const t of [INPUT_0_TXID, INPUT_1_TXID]) {
      expect(t).not.toBe(t.match(/.{2}/g).reverse().join('')); // not a byte palindrome
    }
    expect(PLAN.inputs[0].index).not.toBe(PLAN.inputs[1].index);
  });

  it('EVERY input digest is the one the real signer signed', async () => {
    const tx = await buildUnsignedDeploy(PLAN);
    const ours = deployPlanPreActivationSighashes(PLAN, OPTS);
    expect(ours).toHaveLength(2);
    for (let i = 0; i < 2; i++) {
      const sig = wasmSignatureFor(tx, i);
      expect(schnorr.verify(sig, ours[i], DEPLOYER_XONLY)).toBe(true);
    }
  });

  it('and does NOT match the OTHER input digest (the per-input outpoint really is committed)', async () => {
    const tx = await buildUnsignedDeploy(PLAN);
    const ours = deployPlanPreActivationSighashes(PLAN, OPTS);
    expect(ours[0]).not.toBe(ours[1]);
    expect(schnorr.verify(wasmSignatureFor(tx, 0), ours[1], DEPLOYER_XONLY)).toBe(false);
    expect(schnorr.verify(wasmSignatureFor(tx, 1), ours[0], DEPLOYER_XONLY)).toBe(false);
  });

  it('INPUT ORDER is committed the same way on both sides', async () => {
    // Swap the two inputs. The wasm digest for position 0 must now equal OUR digest for
    // position 0 of the swapped plan, and must NOT equal the unswapped one. If our
    // concatenation ran in a different order than the Rust loop, this is where it shows.
    const swapped = deployPlan({ inputs: [PLAN.inputs[1], PLAN.inputs[0]] });
    const tx = await buildUnsignedDeploy(swapped);
    const ours = deployPlanPreActivationSighashes(swapped, deployOpts(swapped));
    const unswapped = deployPlanPreActivationSighashes(PLAN, OPTS);
    for (let i = 0; i < 2; i++) {
      expect(schnorr.verify(wasmSignatureFor(tx, i), ours[i], DEPLOYER_XONLY)).toBe(true);
    }
    expect(ours[0]).not.toBe(unswapped[0]);
    expect(ours[1]).not.toBe(unswapped[1]);
  });

  it('TXID BYTE ORDER is committed the same way on both sides', async () => {
    // Reverse one txid's bytes. Both stacks must move together; if we hashed the txid
    // reversed relative to the wasm, the recovered digest would stop matching here.
    const rev = INPUT_0_TXID.match(/.{2}/g).reverse().join('');
    const p = deployPlan();
    p.inputs[0] = { ...p.inputs[0], transaction_id: rev };
    const tx = await buildUnsignedDeploy(p);
    const ours = deployPlanPreActivationSighashes(p, deployOpts(p));
    expect(ours[0]).not.toBe(deployPlanPreActivationSighashes(PLAN, OPTS)[0]);
    expect(schnorr.verify(wasmSignatureFor(tx, 0), ours[0], DEPLOYER_XONLY)).toBe(true);
  });

  it('the SECOND OUTPUT is committed: moving one sompi of change moves both digests, on both sides', async () => {
    const p = deployPlan();
    p.outputs[1] = { ...p.outputs[1], value_sompi: p.outputs[1].value_sompi + 1 };
    const tx = await buildUnsignedDeploy(p);
    const ours = deployPlanPreActivationSighashes(p, deployOpts(p));
    const base = deployPlanPreActivationSighashes(PLAN, OPTS);
    expect(ours[0]).not.toBe(base[0]);
    expect(ours[1]).not.toBe(base[1]); // SIG_HASH_ALL: the outputs sub-hash is shared
    for (let i = 0; i < 2; i++) {
      expect(schnorr.verify(wasmSignatureFor(tx, i), ours[i], DEPLOYER_XONLY)).toBe(true);
    }
  });

  it('a SINGLE-OUTPUT deploy (no change) also matches', async () => {
    // The whole 650000000 sompi of inputs less the fee goes into the lock, so there is no
    // change output. Exercises the one-output outputs sub-hash on the multi-input shape.
    const p = deployPlan();
    p.outputs = [{ ...p.outputs[0], value_sompi: 649990000 }];
    const tx = await buildUnsignedDeploy(p);
    const ours = deployPlanPreActivationSighashes(p, deployOpts(p));
    for (let i = 0; i < 2; i++) {
      expect(schnorr.verify(wasmSignatureFor(tx, i), ours[i], DEPLOYER_XONLY)).toBe(true);
    }
  });

  it('the SHIPPED digest differs from the wasm one only by the payload term', async () => {
    // The honest, load-bearing consequence, stated as a test rather than a comment: this wasm
    // build is pre-activation, so its digest is NOT the digest the network checks for a
    // non-empty payload. deployPlanSighashes commits the payload; the wasm does not.
    const shipped = deployPlanSighashes(PLAN, OPTS);
    const preActivation = deployPlanPreActivationSighashes(PLAN, OPTS);
    const tx = await buildUnsignedDeploy(PLAN);
    for (let i = 0; i < 2; i++) {
      expect(shipped[i]).not.toBe(preActivation[i]);
      const sig = wasmSignatureFor(tx, i);
      expect(schnorr.verify(sig, preActivation[i], DEPLOYER_XONLY)).toBe(true);
      // A signature from this wasm build would be REFUSED against the shipped digest, which is
      // exactly the pre-activation refusal the wallet paths name for the user.
      expect(schnorr.verify(sig, shipped[i], DEPLOYER_XONLY)).toBe(false);
    }
  });
});
