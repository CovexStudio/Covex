// covenantRedeemer.guards.test.js
//
// Fail-closed GUARD tests for the hardening added after the security audit
// (SHIP_WITH_NOTES). These assert the redeemer refuses ambiguous / fund-unsafe inputs
// up front, instead of building something that only fails late at the node.
//
// buildSatisfier guards are pure-core. buildUnsignedSpend / broadcast guards exercise ONLY
// the pre-wasm validation: every case below throws BEFORE the lazy `import('@onekeyfe/
// kaspa-wasm')` is reached, so this file - like covenantRedeemer.test.js - never loads the
// wasm under `npm test`. The non-throwing normalization outcomes are pinned via the PURE
// validateUnsignedSpendParams (the exact gate buildUnsignedSpend runs first) and
// normalizeWasmSignature (the exact normalizer signInput runs on the wasm's signature).

import { describe, it, expect } from 'vitest';
import {
  buildSatisfier,
  buildUnsignedSpend,
  broadcast,
  validateUnsignedSpendParams,
  normalizeWasmSignature,
  push65,
} from './covenantRedeemer.js';

const SIG = new Uint8Array(64).fill(0xa1);
const PRE = new Uint8Array(32).fill(0x5e);

// ---------------------------------------------------------------------------
// buildSatisfier: the "branchy" kinds (two distinct winner keys) must NOT guess
// the A/B outcome - they require branch revealA/revealB or winnerIsA.
// ---------------------------------------------------------------------------
describe('buildSatisfier explicit-outcome guard', () => {
  it('oracle_escrow without winnerIsA or A/B branch throws', () => {
    expect(() => buildSatisfier({ kind: 'oracle_escrow', winnerSig: SIG, oracleSig: SIG })).toThrow(/explicit outcome/);
  });

  it('oracle_escrow_refundable claim without winnerIsA throws (claim alone is ambiguous)', () => {
    expect(() => buildSatisfier({ kind: 'oracle_escrow_refundable', branch: 'claim', winnerSig: SIG, oracleSig: SIG })).toThrow(/explicit outcome/);
  });

  it('binary_oracle_select reveal without winnerIsA or A/B branch throws', () => {
    expect(() => buildSatisfier({ kind: 'binary_oracle_select', winnerSig: SIG, preimageBytes: PRE })).toThrow(/explicit outcome/);
  });

  it('binary_oracle_select revealA via branch label alone (no winnerIsA) is allowed', () => {
    expect(() => buildSatisfier({ kind: 'binary_oracle_select', branch: 'revealA', winnerSig: SIG, preimageBytes: PRE })).not.toThrow();
  });

  it('refund branches do not require an outcome (no A/B key choice)', () => {
    expect(() => buildSatisfier({ kind: 'binary_oracle_select', branch: 'refund', refundSig: SIG })).not.toThrow();
    expect(() => buildSatisfier({ kind: 'oracle_escrow_refundable', branch: 'refund', refundSig: SIG })).not.toThrow();
  });
});

// ---------------------------------------------------------------------------
// buildUnsignedSpend: fail-closed input validation (all throw before loadWasm()).
// ---------------------------------------------------------------------------
describe('buildUnsignedSpend fail-closed validation', () => {
  const okUtxo = { transactionId: 'ab'.repeat(32), index: 0, amount: 1_000_000n };
  const base = { utxo: okUtxo, redeemHex: '00', destAddr: 'kaspa:qqexampledest', networkId: 'mainnet', fee: 2000n, kind: 'singlesig' };

  it('missing fee throws', async () => {
    const noFee = { ...base };
    delete noFee.fee;
    await expect(buildUnsignedSpend(noFee)).rejects.toThrow(/fee.*required/);
  });

  it('fee >= utxo amount (output below floor) throws', async () => {
    await expect(buildUnsignedSpend({ ...base, utxo: { ...okUtxo, amount: 1500n }, fee: 2000n })).rejects.toThrow(/spendable floor/);
  });

  it('unsupported networkId throws', async () => {
    await expect(buildUnsignedSpend({ ...base, networkId: 'mainnett' })).rejects.toThrow(/unsupported networkId/);
  });

  it('destination address prefix not matching the network throws', async () => {
    await expect(buildUnsignedSpend({ ...base, networkId: 'mainnet', destAddr: 'kaspatest:qqtest' })).rejects.toThrow(/not a mainnet address/);
  });

  it('a testnet networkId is refused outright (mainnet-only)', async () => {
    await expect(buildUnsignedSpend({ ...base, networkId: 'testnet-10', destAddr: 'kaspatest:qqtest' })).rejects.toThrow(/mainnet-only/);
  });

  it('timelock without a lockTime throws (CLTV operand required)', async () => {
    await expect(buildUnsignedSpend({ ...base, kind: 'timelock' })).rejects.toThrow(/lockTime/);
  });

  it('rcsv without a sequence throws (CSV operand required)', async () => {
    await expect(buildUnsignedSpend({ ...base, kind: 'rcsv' })).rejects.toThrow(/sequence/);
  });

  it('binary_oracle_select refund without a sequence throws (CSV refund)', async () => {
    await expect(buildUnsignedSpend({ ...base, kind: 'binary_oracle_select', branch: 'refund' })).rejects.toThrow(/sequence/);
  });

  it('missing utxo throws', async () => {
    const noUtxo = { ...base };
    delete noUtxo.utxo;
    await expect(buildUnsignedSpend(noUtxo)).rejects.toThrow(/utxo/);
  });
});

// ---------------------------------------------------------------------------
// Redeem-path P1 hardening: hoisted kind/branch canonicalization. The pure
// validateUnsignedSpendParams is the gate buildUnsignedSpend runs FIRST, so both
// the throwing AND the non-throwing normalization outcomes are pinned here
// without loading the wasm.
// ---------------------------------------------------------------------------
describe('buildUnsignedSpend hoisted branch/kind normalization (redeem-path P1)', () => {
  const okUtxo = { transactionId: 'ab'.repeat(32), index: 0, amount: 1_000_000n };
  const base = { utxo: okUtxo, redeemHex: '00', destAddr: 'kaspa:qqexampledest', networkId: 'mainnet', fee: 2000n };

  it('htlc refund without a lockTime throws (backend redeem_htlc gates the refund with CLTV)', async () => {
    await expect(buildUnsignedSpend({ ...base, kind: 'htlc', branch: 'refund' })).rejects.toThrow(/lockTime/);
  });

  it('htlc refund does NOT require a sequence: the backend compiles CLTV, not CSV', () => {
    // Verified read-only against backend/src/covenant_builder.rs redeem_htlc (~:1346): the
    // refund arm is `<lock_daa> OpCheckLockTimeVerify <sender> OpCheckSig` - an ABSOLUTE
    // DAA lock, no OpCheckSequenceVerify anywhere in the redeem. So with a lockTime present
    // the gate passes with sequence undefined; adding a CSV sequence gate here would reject
    // valid refunds in-browser. This test pins that deliberate absence.
    const v = validateUnsignedSpendParams({ ...base, kind: 'htlc', branch: 'refund', lockTime: 475165565n });
    expect(v.needsLockTime).toBe(true);
    expect(v.needsSequence).toBe(false);
    expect(v.isRefundBranch).toBe(true);
  });

  it("a ':param'-suffixed kind string still hits the gates (canonicalKindBase hoist)", async () => {
    await expect(buildUnsignedSpend({ ...base, kind: 'htlc:475165565', branch: 'refund' })).rejects.toThrow(/lockTime/);
    await expect(buildUnsignedSpend({ ...base, kind: 'rcsv:10' })).rejects.toThrow(/sequence/);
    // The deploy wizard's alias for the relative-CSV primitive folds to rcsv too.
    await expect(buildUnsignedSpend({ ...base, kind: 'relative_timelock' })).rejects.toThrow(/sequence/);
  });

  it('deadman branch=undefined normalizes deterministically to the owner claim arm (no CLTV gate)', () => {
    const v = validateUnsignedSpendParams({ ...base, kind: 'deadman' });
    expect(v.branchLabel).toBe('claim');
    expect(v.isRefundBranch).toBe(false);
    expect(v.needsLockTime).toBe(false);
  });

  it("deadman branch 'heir' (the honest ELSE label) folds to refund and throws on a missing lockTime", async () => {
    await expect(buildUnsignedSpend({ ...base, kind: 'deadman', branch: 'heir' })).rejects.toThrow(/lockTime/);
    // ... even when the kind string carries a param suffix.
    await expect(buildUnsignedSpend({ ...base, kind: 'deadman:475165565', branch: 'heir' })).rejects.toThrow(/lockTime/);
  });

  it('an unrecognized branch for the kind throws EARLY (fail-closed), not late at the node', async () => {
    await expect(buildUnsignedSpend({ ...base, kind: 'htlc', branch: 'refnd' })).rejects.toThrow(/unrecognized branch/);
    await expect(buildUnsignedSpend({ ...base, kind: 'deadman', branch: 'banana' })).rejects.toThrow(/unrecognized branch/);
    // deadman's 'heir' must not leak into other kinds: on htlc it is simply not a branch.
    await expect(buildUnsignedSpend({ ...base, kind: 'htlc', branch: 'heir' })).rejects.toThrow(/unrecognized branch/);
  });

  it("the backend's snake_case spend_plan.branch echo ('reveal_a'/'reveal_b') is recognized", () => {
    expect(validateUnsignedSpendParams({ ...base, kind: 'binary_oracle_select', branch: 'reveal_a' }).branchLabel).toBe('revealA');
    expect(validateUnsignedSpendParams({ ...base, kind: 'binary_oracle_select', branch: 'reveal_b' }).branchLabel).toBe('revealB');
  });

  it('oracle_*_refundable refund without a sequence throws (CSV refund operand), incl. the refundA alias', async () => {
    await expect(buildUnsignedSpend({ ...base, kind: 'oracle_enforced_refundable', branch: 'refund' })).rejects.toThrow(/sequence/);
    await expect(buildUnsignedSpend({ ...base, kind: 'oracle_escrow_refundable', branch: 'refundA' })).rejects.toThrow(/sequence/);
  });

  it('channel with an omitted branch normalizes to the cooperative close (the backend default)', () => {
    const v = validateUnsignedSpendParams({ ...base, kind: 'channel' });
    expect(['close', 'closeA']).toContain(v.branchLabel);
    expect(v.isRefundBranch).toBe(false);
    expect(v.needsLockTime).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Redeem-path P1 hardening: STRICT wasm signature shape validation. signInput
// routes createInputSignature's return through normalizeWasmSignature; only the
// exact shapes {64 raw, 65 sig||type, 66 canonically 0x41-framed} may pass.
// ---------------------------------------------------------------------------
describe('normalizeWasmSignature strict shape validation (redeem-path P1)', () => {
  const RAW = new Uint8Array(64).fill(0xc5);

  it('accepts exactly the 3 known shapes and yields the identical raw 64 bytes', () => {
    expect(Array.from(normalizeWasmSignature(RAW))).toEqual(Array.from(RAW));
    const sig65 = new Uint8Array(65);
    sig65.set(RAW, 0);
    sig65[64] = 0x01; // sig || sighashtype
    expect(Array.from(normalizeWasmSignature(sig65))).toEqual(Array.from(RAW));
    // 66-byte push-ready framing [0x41 || sig64 || 0x01] (what kaspa-wasm 1.0.2 returns).
    expect(Array.from(normalizeWasmSignature(push65(RAW)))).toEqual(Array.from(RAW));
  });

  it('a 63-byte blob throws, naming the observed length AND the accepted shapes', () => {
    expect(() => normalizeWasmSignature(new Uint8Array(63))).toThrow(/63-byte/);
    expect(() => normalizeWasmSignature(new Uint8Array(63))).toThrow(/64.*65.*66/s);
  });

  it('a 67-byte blob throws, naming the observed length (a silent slice could double-frame)', () => {
    expect(() => normalizeWasmSignature(new Uint8Array(67))).toThrow(/67-byte/);
    expect(() => normalizeWasmSignature(new Uint8Array(67))).toThrow(/64.*65.*66/s);
  });

  it('a 66-byte blob WITHOUT the canonical [0x41 .. 0x01] framing throws (never guess)', () => {
    const badLead = Uint8Array.from(push65(RAW));
    badLead[0] = 0x40; // not OpData65
    expect(() => normalizeWasmSignature(badLead)).toThrow(/push framing/);
    const badTail = Uint8Array.from(push65(RAW));
    badTail[65] = 0x02; // not SIG_HASH_ALL
    expect(() => normalizeWasmSignature(badTail)).toThrow(/push framing/);
  });
});

// ---------------------------------------------------------------------------
// broadcast: network allow-list (throws before loadWasm()).
// ---------------------------------------------------------------------------
describe('broadcast network allow-list', () => {
  it('rejects an unknown networkId before touching the network', async () => {
    await expect(broadcast({}, 'mainnett')).rejects.toThrow(/unsupported networkId/);
    await expect(broadcast({}, '')).rejects.toThrow(/unsupported networkId/);
  });
});
