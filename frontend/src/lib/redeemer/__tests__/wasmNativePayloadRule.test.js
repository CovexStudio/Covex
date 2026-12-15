// wasmNativePayloadRule.test.js
//
// PERMANENT REGRESSION GATE for the covenant-spend SIGNED sighash. This pins the ONE
// empirical fact that determines the correct fund-path fix, so nobody re-attempts the
// REFUTED fix (see docs/SIGHASH_PARITY.md "Alignment attempt REFUTED"):
//
//   The @onekeyfe/kaspa-wasm 1.0.2 build the redeemer signs with is PRE-Toccata. For a
//   NATIVE-subnetwork tx it commits payload_hash = ZERO_HASH and IGNORES the payload
//   bytes entirely - even a NON-EMPTY payload. So `createInputSignature` (signInput)
//   produces a signature over the EMPTY-payload sighash NO MATTER what payload the tx
//   carries. Setting buildUnsignedSpend's payload to the backend marker
//   b"covex-p2sh-spend" therefore does NOT change what the wasm signs; it would produce
//   a ZERO_HASH signature the Toccata node REJECTS for the non-empty broadcast tx
//   ("false stack entry"), i.e. it strands the honest spend rather than fixing it.
//
// The CORRECT alignment (what the TN12-proven games/pot path already does) is to sign
// the backend's Toccata sighash (prep.sighash) with a RAW BIP340 schnorr.sign after
// verifying it locally via calcSpendSighashHex/spendPlanSighashHex WITH the marker
// payload. This test also pins that: a raw schnorr signature over
// calcSpendSighashHex({...payloadHex: marker}) reproduces the backend Rust golden
// (d4eeaa04...), i.e. it is a signature over the exact digest the node computes for the
// backend's non-empty-payload broadcast tx.
//
// If the FIRST assertion below ever FLIPS (the wasm starts committing the payload), the
// wasm has been bumped to a Toccata build and the marker-in-buildUnsignedSpend approach
// becomes viable - but that is a FUND-PATH change that MUST be re-proven with a real
// TN12 end-to-end spend (docs/SIGHASH_PARITY.md), not merged on this test flipping.

import { describe, it, expect, beforeAll, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { schnorr } from '@noble/curves/secp256k1';
import { initSync } from '@onekeyfe/kaspa-wasm/kaspa.js';
import * as kaspa from '@onekeyfe/kaspa-wasm/kaspa.js';

// The app imports the bare specifier (lazy, inside loadWasm); alias it to the SAME
// initialized namespace so buildUnsignedSpend/signInput run against the real wasm.
vi.mock('@onekeyfe/kaspa-wasm', async () => await import('@onekeyfe/kaspa-wasm/kaspa.js'));

import { buildUnsignedSpend, signInput, bytesToHex, hexToBytes } from '../covenantRedeemer';
import { calcSpendSighashHex } from '../spendSighash';

// hex("covex-p2sh-spend") - the non-empty payload the backend commits on every covenant
// spend (covenant_builder.rs prepare_spend_handler) and echoes as spend_plan.payload_hex.
const MARKER = '636f7665782d703273682d7370656e64';

const PRIV = '11'.repeat(32);
const PK = bytesToHex(schnorr.getPublicKey(PRIV));
const REDEEM = '20' + PK + 'ac'; // single-sig P2PK-in-P2SH (OpData32 <xonly> OpCheckSig)
const DEST = 'kaspa:qpumuen7l8wthtz45p3ftn58pvrs9xlumvkuu2xet8egzkcklqtes4ypce9sf';
const UTXO = { transactionId: '77'.repeat(32), index: 0, amount: 500000000n };
const FEE = 2000n;

beforeAll(() => {
  const wasmPath = fileURLToPath(new URL('../../../../node_modules/@onekeyfe/kaspa-wasm/kaspa_bg.wasm.bin', import.meta.url));
  initSync({ module: new Uint8Array(readFileSync(wasmPath)) });
});

const spendParams = (payloadHex) => ({
  transactionId: UTXO.transactionId,
  index: 0,
  amountSompi: UTXO.amount,
  redeemHex: REDEEM,
  destAddr: DEST,
  outputValueSompi: UTXO.amount - FEE,
  lockTime: 0,
  sequence: 0,
  sigOpCount: 1,
  payloadHex,
});

describe('kaspa-wasm native-subnetwork payload rule (fund-path constraint)', () => {
  it('the two payload rules produce DIFFERENT sighashes (empty ZERO_HASH vs non-empty marker)', () => {
    const hEmpty = calcSpendSighashHex(spendParams(''));
    const hMarker = calcSpendSighashHex(spendParams(MARKER));
    expect(hEmpty).not.toBe(hMarker);
  });

  it('signInput over buildUnsignedSpend commits the EMPTY-payload sighash (current empty build)', async () => {
    const tx = await buildUnsignedSpend({
      utxo: UTXO, redeemHex: REDEEM, destAddr: DEST, networkId: 'mainnet', fee: FEE, kind: 'singlesig',
    });
    const sig = await signInput(tx, 0, PRIV);
    expect(schnorr.verify(sig, calcSpendSighashHex(spendParams('')), PK)).toBe(true);
    expect(schnorr.verify(sig, calcSpendSighashHex(spendParams(MARKER)), PK)).toBe(false);
  });

  it('DECISIVE: even a NON-EMPTY marker payload on the tx is IGNORED by the wasm signer', async () => {
    // Build the tx WITH the marker payload directly (bypassing buildUnsignedSpend's empty
    // default) and sign it with the redeemer's real signInput. If the wasm committed the
    // payload, this signature would verify against the MARKER sighash. It does NOT - it
    // still verifies against the EMPTY (ZERO_HASH) sighash. THIS is why setting
    // buildUnsignedSpend's payload to the marker cannot fix the non-custodial spend path.
    const { Transaction, payToScriptHashScript, payToAddressScript } = kaspa;
    const p2sh = payToScriptHashScript(hexToBytes(REDEEM));
    const outpoint = { transactionId: UTXO.transactionId, index: 0 };
    const txMarker = new Transaction({
      version: 0,
      inputs: [{
        previousOutpoint: outpoint, signatureScript: new Uint8Array(0), sequence: 0n, sigOpCount: 1,
        utxo: { outpoint, address: undefined, amount: UTXO.amount, scriptPublicKey: p2sh, blockDaaScore: 0n, isCoinbase: false },
      }],
      outputs: [{ value: UTXO.amount - FEE, scriptPublicKey: payToAddressScript(DEST) }],
      lockTime: 0n, subnetworkId: new Uint8Array(20), gas: 0n, payload: hexToBytes(MARKER),
    });
    const sig = await signInput(txMarker, 0, PRIV);
    expect(schnorr.verify(sig, calcSpendSighashHex(spendParams('')), PK)).toBe(true);   // ZERO_HASH
    expect(schnorr.verify(sig, calcSpendSighashHex(spendParams(MARKER)), PK)).toBe(false); // marker ignored
  });
});

describe('the CORRECT non-custodial signing pattern (raw schnorr over the backend Toccata digest)', () => {
  // tests/fixtures/sighash_vector.json pins the vendored-Rust / node Toccata sighash for a
  // fixed non-empty-payload spend: d4eeaa04... The games/pot path (TN12-proven) signs THIS
  // digest with a raw schnorr.sign. Reproduce it here so the correct fix is regression-pinned.
  const FIXTURE = JSON.parse(readFileSync(
    fileURLToPath(new URL('../../../../../tests/fixtures/sighash_vector.json', import.meta.url)), 'utf8'));

  it('a raw schnorr.sign over calcSpendSighashHex(marker) reproduces + verifies against the backend golden', () => {
    const s = FIXTURE.spend;
    const digest = calcSpendSighashHex({
      transactionId: s.input_txid, index: s.input_index, amountSompi: s.utxo_amount,
      redeemHex: s.redeem_hex, outputScriptHex: s.output_script_hex, outputScriptVersion: s.output_script_version,
      outputValueSompi: s.output_value, lockTime: s.lock_time, sequence: s.input_sequence,
      sigOpCount: s.input_sig_op_count, payloadHex: s.payload_hex,
    });
    expect(digest).toBe(FIXTURE.expected_sighash_hex); // == d4eeaa04... (node Toccata rule)
    // A raw BIP340 signature over that digest verifies as the node would verify it.
    const sig = schnorr.sign(digest, PRIV);
    expect(schnorr.verify(sig, digest, PK)).toBe(true);
    // ...and does NOT verify against the empty-payload sighash the wasm signer would emit.
    const emptyDigest = calcSpendSighashHex({
      transactionId: s.input_txid, index: s.input_index, amountSompi: s.utxo_amount,
      redeemHex: s.redeem_hex, outputScriptHex: s.output_script_hex, outputScriptVersion: s.output_script_version,
      outputValueSompi: s.output_value, lockTime: s.lock_time, sequence: s.input_sequence,
      sigOpCount: s.input_sig_op_count, payloadHex: '',
    });
    expect(schnorr.verify(sig, emptyDigest, PK)).toBe(false);
  });
});
