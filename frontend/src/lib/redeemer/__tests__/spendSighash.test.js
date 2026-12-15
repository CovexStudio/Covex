// spendSighash.test.js - gates for the PURE spend-sighash calculator (multi-party
// plan I2: client-side co-signature validation needs the tx sighash BEFORE broadcast).
//
// lib/redeemer/spendSighash.js is a pure extraction of the sighash construction the
// redeemer's spend path ALREADY commits: the single-input/single-output P2SH spend
// shape buildUnsignedSpend produces (version 0, native subnetwork, gas 0, EMPTY
// payload). The layout was proven byte-for-byte in __tests__/sighash_parity.test.js
// against BOTH the vendored consensus golden vector and the actual message the
// browser kaspa-wasm createInputSignature signs. This file pins the extracted module
// to the SAME committed constants, so any drift from the proven construction goes red:
//
//   - tests/fixtures/sighash_vector.json is the canonical fixed spend. For its exact
//     fields, the ZERO_HASH-payload sighash (the rule the browser wasm applies to a
//     native tx, and the rule BOTH stacks apply to the empty-payload spends this
//     module is scoped to) is the committed constant
//     68e350d5074f3531b153103f3d445d83fca969061f503685fd45e2b44739463b
//     (sighash_parity.test.js BROWSER_WASM - recovered from a real wasm signature via
//     schnorr.verify AND reproduced by the independent JS reimplementation there).
//
// The companion spendSighash.wasm.test.js closes the loop against the REAL wasm
// signer (buildUnsignedSpend + signInput) for a multisig m-of-n spend.

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { schnorr } from '@noble/curves/secp256k1';
import { calcSpendSighashHex, outputScriptForAddress, spendPlanSighashHex } from '../spendSighash';
import { decodeKaspaAddress } from '../../multiparty/kaspaAddress';

// The committed browser-stack sighash for the fixture spend (see header). Any change
// here is a FUND-PATH change and must be re-proven against a real wasm signature.
const FIXTURE_ZERO_PAYLOAD_SIGHASH = '68e350d5074f3531b153103f3d445d83fca969061f503685fd45e2b44739463b';

const FIXTURE_PATH = fileURLToPath(new URL('../../../../../tests/fixtures/sighash_vector.json', import.meta.url));
const fixture = JSON.parse(readFileSync(FIXTURE_PATH, 'utf8'));

// Ground-truth address vectors captured from kaspa-wasm (see kaspaAddress.test.js).
const SCHNORR_TESTNET = 'kaspa:qpumuen7l8wthtz45p3ftn58pvrs9xlumvkuu2xet8egzkcklqtes4ypce9sf';
const ECDSA_TESTNET = 'kaspa:qyp8n0nx0muaewav2ksx99wwsu9swq5mlndjmn3gm9vl9q2mzmup0xqyr5q6q2p';
const P2SH_TESTNET = 'kaspa:ppdasck4wy4wtn7p8fht0g4hjyzf57yzqrahvqdvg8707sjevhtvxpwqv8e5a';

function fixtureParams(overrides = {}) {
  const s = fixture.spend;
  return {
    transactionId: s.input_txid,
    index: s.input_index,
    amountSompi: s.utxo_amount,
    redeemHex: s.redeem_hex,
    outputScriptHex: s.output_script_hex,
    outputScriptVersion: s.output_script_version,
    outputValueSompi: s.output_value,
    lockTime: s.lock_time,
    sequence: s.input_sequence,
    sigOpCount: s.input_sig_op_count,
    ...overrides,
  };
}

describe('calcSpendSighashHex: pinned to the proven fixture construction', () => {
  it('reproduces the committed sighash for the canonical fixture spend', () => {
    expect(calcSpendSighashHex(fixtureParams())).toBe(FIXTURE_ZERO_PAYLOAD_SIGHASH);
  });

  it('the returned hash is a usable BIP340 message (sign + verify round-trip)', () => {
    const h = calcSpendSighashHex(fixtureParams());
    const priv = '11'.repeat(32);
    const sig = schnorr.sign(h, priv);
    expect(schnorr.verify(sig, h, schnorr.getPublicKey(priv))).toBe(true);
  });

  it('every committed field moves the hash (lockTime, sequence, sigOpCount, value, dest script, outpoint)', () => {
    const base = calcSpendSighashHex(fixtureParams());
    expect(calcSpendSighashHex(fixtureParams({ lockTime: 1 }))).not.toBe(base);
    expect(calcSpendSighashHex(fixtureParams({ sequence: 5 }))).not.toBe(base);
    expect(calcSpendSighashHex(fixtureParams({ sigOpCount: 3 }))).not.toBe(base);
    expect(calcSpendSighashHex(fixtureParams({ outputValueSompi: 1234 }))).not.toBe(base);
    expect(calcSpendSighashHex(fixtureParams({ index: 1 }))).not.toBe(base);
    expect(
      calcSpendSighashHex(fixtureParams({ outputScriptHex: '20' + '33'.repeat(32) + 'ac' })),
    ).not.toBe(base);
  });

  it('accepts bigint / numeric-string sompi and returns lowercase 64-hex', () => {
    const h = calcSpendSighashHex(fixtureParams({
      amountSompi: BigInt(fixture.spend.utxo_amount),
      outputValueSompi: String(fixture.spend.output_value),
    }));
    expect(h).toBe(FIXTURE_ZERO_PAYLOAD_SIGHASH);
    expect(h).toMatch(/^[0-9a-f]{64}$/);
  });

  it('fail-closed: malformed inputs throw instead of hashing garbage', () => {
    expect(() => calcSpendSighashHex(fixtureParams({ transactionId: 'zz' }))).toThrow();
    expect(() => calcSpendSighashHex(fixtureParams({ transactionId: '11'.repeat(16) }))).toThrow(/txid|transaction/i);
    expect(() => calcSpendSighashHex(fixtureParams({ redeemHex: '' }))).toThrow();
    expect(() => calcSpendSighashHex(fixtureParams({ sigOpCount: undefined }))).toThrow(/sigOpCount/i);
    expect(() => calcSpendSighashHex(fixtureParams({ outputScriptHex: undefined }))).toThrow();
    expect(() => calcSpendSighashHex(fixtureParams({ outputValueSompi: undefined }))).toThrow();
  });
});

describe('calcSpendSighashHex: non-empty payload commits the OFFICIAL native rule (backend parity)', () => {
  // The fixture is the CANONICAL Rust<->browser interop anchor. tests/fixtures/sighash_vector.json
  // pins expected_sighash_hex = the vendored Rust calc_schnorr_signature_hash over the SAME fixed
  // spend with payload = b"covex-p2sh-spend" (payload_hex). Reproducing it here proves the browser
  // calc agrees with the BACKEND signer byte-for-byte on the non-empty-payload spend the games/pot
  // money path uses (the empty-payload golden above is the browser-BUILT-spend anchor). This closes
  // the loop docs/SIGHASH_PARITY.md left open. Any drift is a FUND-PATH change.
  const BACKEND_GOLDEN = fixture.expected_sighash_hex; // d4eeaa044dfa960a72dae4d51d4e4e69a7a5a9d93ff4238b11c9f1620a3121b3

  it('reproduces the committed backend Rust golden for the fixture spend + covex-p2sh-spend payload', () => {
    expect(BACKEND_GOLDEN).toBe('d4eeaa044dfa960a72dae4d51d4e4e69a7a5a9d93ff4238b11c9f1620a3121b3');
    expect(calcSpendSighashHex(fixtureParams({ payloadHex: fixture.spend.payload_hex }))).toBe(BACKEND_GOLDEN);
  });

  it('the non-empty payload changes the hash vs the empty-payload default (purely the payload term)', () => {
    const empty = calcSpendSighashHex(fixtureParams());
    const nonEmpty = calcSpendSighashHex(fixtureParams({ payloadHex: fixture.spend.payload_hex }));
    expect(empty).toBe(FIXTURE_ZERO_PAYLOAD_SIGHASH); // browser-built-spend anchor unchanged
    expect(nonEmpty).toBe(BACKEND_GOLDEN);
    expect(nonEmpty).not.toBe(empty);
  });

  it('an empty / omitted payloadHex is identical to the empty-payload rule (back-compat)', () => {
    const base = calcSpendSighashHex(fixtureParams());
    expect(calcSpendSighashHex(fixtureParams({ payloadHex: '' }))).toBe(base);
    expect(calcSpendSighashHex(fixtureParams({ payloadHex: undefined }))).toBe(base);
  });

  it('fail-closed: a malformed payloadHex throws instead of hashing garbage', () => {
    expect(() => calcSpendSighashHex(fixtureParams({ payloadHex: 'zz' }))).toThrow(/payloadHex/i);
    expect(() => calcSpendSighashHex(fixtureParams({ payloadHex: 'abc' }))).toThrow(/payloadHex/i); // odd length
  });
});

describe('outputScriptForAddress: pure address -> scriptPublicKey (all three Kaspa versions)', () => {
  it('schnorr PubKey address -> OpData32 <xonly> OpCheckSig, version 0', () => {
    const { payload } = decodeKaspaAddress(SCHNORR_TESTNET);
    const hex = Array.from(payload).map((b) => b.toString(16).padStart(2, '0')).join('');
    const out = outputScriptForAddress(SCHNORR_TESTNET);
    expect(out.version).toBe(0);
    expect(out.scriptHex).toBe(`20${hex}ac`);
  });

  it('ECDSA address -> OpData33 <compressed key> OpCheckSigECDSA, version 0', () => {
    const { payload } = decodeKaspaAddress(ECDSA_TESTNET);
    const hex = Array.from(payload).map((b) => b.toString(16).padStart(2, '0')).join('');
    const out = outputScriptForAddress(ECDSA_TESTNET);
    expect(out.version).toBe(0);
    expect(out.scriptHex).toBe(`21${hex}ab`);
  });

  it('P2SH address -> OpBlake2b OpData32 <hash> OpEqual, version 0', () => {
    const { payload } = decodeKaspaAddress(P2SH_TESTNET);
    const hex = Array.from(payload).map((b) => b.toString(16).padStart(2, '0')).join('');
    const out = outputScriptForAddress(P2SH_TESTNET);
    expect(out.version).toBe(0);
    expect(out.scriptHex).toBe(`aa20${hex}87`);
  });

  it('rejects garbage instead of producing a burnable script', () => {
    expect(() => outputScriptForAddress('kaspatest:zzzz')).toThrow();
    expect(() => outputScriptForAddress('')).toThrow();
  });

  it('destAddr routing in calcSpendSighashHex equals the explicit-script form', () => {
    const { payload } = decodeKaspaAddress(SCHNORR_TESTNET);
    const hex = Array.from(payload).map((b) => b.toString(16).padStart(2, '0')).join('');
    const viaAddr = calcSpendSighashHex(fixtureParams({
      outputScriptHex: undefined, outputScriptVersion: undefined, destAddr: SCHNORR_TESTNET,
    }));
    const viaScript = calcSpendSighashHex(fixtureParams({
      outputScriptHex: `20${hex}ac`, outputScriptVersion: 0,
    }));
    expect(viaAddr).toBe(viaScript);
  });
});

describe('spendPlanSighashHex: maps a backend spend_plan + the USER-chosen destination', () => {
  // The exact spend_plan shape /covenant/p2sh/prepare-spend returns (string sompi kept
  // as numbers here; the mapper must coerce exactly like verifyAndSignSpend does).
  const plan = {
    input: { transaction_id: fixture.spend.input_txid, index: 0, amount_sompi: 100000000 },
    redeem_hex: fixture.spend.redeem_hex,
    destination_addr: SCHNORR_TESTNET,
    output_amount_sompi: 99990000,
    fee_sompi: 10000,
    lock_time: 0,
    sequence: 0,
    sig_op_count: 1,
    kind_base: 'singlesig',
    total: null,
    branch: null,
  };

  it('equals the direct calculation over the same fields (dest = the UI value, not the echo)', () => {
    const direct = calcSpendSighashHex({
      transactionId: plan.input.transaction_id,
      index: 0,
      amountSompi: 100000000,
      redeemHex: plan.redeem_hex,
      destAddr: SCHNORR_TESTNET,
      outputValueSompi: 99990000,
      lockTime: 0,
      sequence: 0,
      sigOpCount: 1,
    });
    expect(spendPlanSighashHex(plan, { intendedDest: SCHNORR_TESTNET })).toBe(direct);
  });

  it('recomputes sig-op count from the kind (multisig total = N), never trusting the plan blindly', () => {
    const ms = {
      ...plan,
      kind_base: 'multisig',
      total: 3,
      sig_op_count: 3,
    };
    const got = spendPlanSighashHex(ms, { intendedDest: SCHNORR_TESTNET });
    const direct = calcSpendSighashHex({
      transactionId: plan.input.transaction_id,
      index: 0,
      amountSompi: 100000000,
      redeemHex: plan.redeem_hex,
      destAddr: SCHNORR_TESTNET,
      outputValueSompi: 99990000,
      lockTime: 0,
      sequence: 0,
      sigOpCount: 3,
    });
    expect(got).toBe(direct);
    // A plan that LIES about sig_op_count is refused, not silently rehashed.
    expect(() => spendPlanSighashHex({ ...ms, sig_op_count: 1 }, { intendedDest: SCHNORR_TESTNET })).toThrow(/sig_op_count/i);
  });

  it('derives the output as input - fee and refuses a plan whose stated output disagrees', () => {
    expect(() => spendPlanSighashHex({ ...plan, output_amount_sompi: 1 }, { intendedDest: SCHNORR_TESTNET })).toThrow(/output/i);
  });

  it('fail-closed on a missing destination or plan', () => {
    expect(() => spendPlanSighashHex(plan, {})).toThrow(/intendedDest/i);
    expect(() => spendPlanSighashHex(null, { intendedDest: SCHNORR_TESTNET })).toThrow();
  });

  it('forwards opts.payloadHex so a BACKEND (non-empty payload) plan matches the server sighash', () => {
    const MARKER = '636f7665782d703273682d7370656e64'; // hex("covex-p2sh-spend"), the backend spend marker
    const withMarker = spendPlanSighashHex(plan, { intendedDest: SCHNORR_TESTNET, payloadHex: MARKER });
    const direct = calcSpendSighashHex({
      transactionId: plan.input.transaction_id, index: 0, amountSompi: 100000000,
      redeemHex: plan.redeem_hex, destAddr: SCHNORR_TESTNET, outputValueSompi: 99990000,
      lockTime: 0, sequence: 0, sigOpCount: 1, payloadHex: MARKER,
    });
    expect(withMarker).toBe(direct);
    // The marker DEMONSTRABLY moves the digest away from the empty-payload default (the bug this
    // fixes: the guard used to recompute the empty-payload sighash and refuse honest payouts).
    expect(withMarker).not.toBe(spendPlanSighashHex(plan, { intendedDest: SCHNORR_TESTNET }));
  });
});
