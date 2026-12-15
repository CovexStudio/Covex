// spendSighash.wasm.test.js - closes the loop between the PURE extracted sighash
// (lib/redeemer/spendSighash.js) and what the REAL redeemer signing path commits.
//
// The redeemer's spend path is buildUnsignedSpend -> signInput -> kaspa-wasm
// createInputSignature, which never exposes the digest. Per the recovery trick proven
// in sighash_parity.test.js, a candidate 32-byte hash H is the message the wasm signed
// iff schnorr.verify(sig, H, xonly) is true. So this test:
//
//   1. loads the REAL @onekeyfe/kaspa-wasm (the explicit kaspa.js bindgen entry +
//      initSync, exactly like sighash_parity.test.js - the bare specifier the app uses
//      is vi.mock-aliased to that same initialized namespace), then
//   2. runs the ACTUAL buildUnsignedSpend + signInput for a 2-of-3 multisig covenant
//      spend (the I2 shape: sigOpCount = total = 3), and
//   3. asserts the wasm signature verifies against calcSpendSighashHex over the same
//      parameters - and does NOT verify against a wrong-parameter hash.
//
// This is the strongest available gate that a co-signature validated against the
// extracted sighash is validated against the EXACT message the node will check.

import { describe, it, expect, beforeAll, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { schnorr } from '@noble/curves/secp256k1';
import { initSync } from '@onekeyfe/kaspa-wasm/kaspa.js';
import * as kaspa from '@onekeyfe/kaspa-wasm/kaspa.js';

// The app imports the bare specifier (lazy, inside loadWasm); alias it to the SAME
// namespace this test initializes, so buildUnsignedSpend/signInput run for real.
vi.mock('@onekeyfe/kaspa-wasm', async () => await import('@onekeyfe/kaspa-wasm/kaspa.js'));

import { buildUnsignedSpend, signInput, bytesToHex } from '../covenantRedeemer';
import { calcSpendSighashHex, outputScriptForAddress } from '../spendSighash';

const PRIV1 = '11'.repeat(32);
const PK1 = bytesToHex(schnorr.getPublicKey(PRIV1));
const PK2 = bytesToHex(schnorr.getPublicKey('22'.repeat(32)));
const PK3 = bytesToHex(schnorr.getPublicKey('33'.repeat(32)));

// 2-of-3 multisig redeem: OP_2 <pk1> <pk2> <pk3> OP_3 OpCheckMultiSig.
const REDEEM_2OF3 = '52' + [PK1, PK2, PK3].map((p) => '20' + p).join('') + '53ae';

// Ground-truth schnorr testnet address vector (kaspaAddress.test.js, captured from wasm).
const DEST = 'kaspa:qpumuen7l8wthtz45p3ftn58pvrs9xlumvkuu2xet8egzkcklqtes4ypce9sf';

const UTXO = {
  transactionId: '7777777777777777777777777777777777777777777777777777777777777777',
  index: 0,
  amount: 500000000n,
};
const FEE = 2000n;

beforeAll(() => {
  const wasmPath = fileURLToPath(new URL('../../../../node_modules/@onekeyfe/kaspa-wasm/kaspa_bg.wasm.bin', import.meta.url));
  initSync({ module: new Uint8Array(readFileSync(wasmPath)) });
});

describe('extracted sighash == the message the REAL redeemer signs (multisig 2-of-3 spend)', () => {
  it('outputScriptForAddress byte-matches the wasm payToAddressScript', () => {
    const spk = kaspa.payToAddressScript(DEST);
    const pj = spk.toJSON ? spk.toJSON() : spk;
    const ours = outputScriptForAddress(DEST);
    expect(ours.scriptHex).toBe(String(pj.script).toLowerCase());
    expect(Number(pj.version)).toBe(ours.version);
  });

  it('signInput over buildUnsignedSpend verifies against calcSpendSighashHex, and only against it', async () => {
    const tx = await buildUnsignedSpend({
      utxo: UTXO,
      redeemHex: REDEEM_2OF3,
      destAddr: DEST,
      networkId: 'mainnet',
      fee: FEE,
      kind: 'multisig',
      total: 3,
    });
    const sig = await signInput(tx, 0, PRIV1); // raw 64-byte BIP340 sig

    const params = {
      transactionId: UTXO.transactionId,
      index: UTXO.index,
      amountSompi: UTXO.amount,
      redeemHex: REDEEM_2OF3,
      destAddr: DEST,
      outputValueSompi: UTXO.amount - FEE,
      lockTime: 0,
      sequence: 0,
      sigOpCount: 3, // multisig commits total (N)
    };
    const h = calcSpendSighashHex(params);
    expect(schnorr.verify(sig, h, PK1)).toBe(true);

    // Verify the verifier: a hash over ANY wrong parameter must NOT match the wasm
    // signature (this is exactly how a co-signature over divergent parameters is caught).
    for (const bad of [
      { ...params, outputValueSompi: UTXO.amount - FEE - 1n },
      { ...params, lockTime: 1 },
      { ...params, sequence: 1 },
      { ...params, sigOpCount: 2 },
      { ...params, index: 1 },
    ]) {
      expect(schnorr.verify(sig, calcSpendSighashHex(bad), PK1)).toBe(false);
    }
  });
});
