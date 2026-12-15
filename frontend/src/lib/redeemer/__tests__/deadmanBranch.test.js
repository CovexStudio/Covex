// deadmanBranch.test.js - multi-party plan I6: the dead-man's HEIR branch must be a
// first-class citizen of the pure redeemer core under its HONEST label.
//
// The backend accepts branch "heir" (or "refund") for the ELSE/CLTV branch
// (covenant_builder.rs ~4828) and ECHOES the raw request label back in
// spend_plan.branch - so when the UI honestly says "heir", that exact string flows
// into buildUnsignedSpend (via verifyAndSignSpend) and buildSatisfier. Before I6
// the pure core only knew "refund": branch "heir" silently skipped the fail-closed
// CLTV lockTime check and, worse, buildSatisfier would select the OWNER (OP_TRUE)
// arm for an heir signature - a doomed-at-the-node spend. These tests pin the
// "heir" synonym to the exact "refund" behavior, scoped to the deadman kind only.

import { describe, it, expect } from 'vitest';
import { schnorr } from '@noble/curves/secp256k1';
import { buildUnsignedSpend, buildSatisfier, assertSignerForBranch, OPCODES, bytesToHex } from '../covenantRedeemer';

const TXID = 'ab'.repeat(32);
const DEST_TN = 'kaspa:qpumuen7l8wthtz45p3ftn58pvrs9xlumvkuu2xet8egzkcklqtes4ypce9sf';
// Shape-only redeem (validation under test runs before any script parsing).
const REDEEM_HEX = `20${'11'.repeat(32)}ac`;

const base = {
  utxo: { transactionId: TXID, index: 0, amount: 100000n },
  redeemHex: REDEEM_HEX,
  destAddr: DEST_TN,
  networkId: 'mainnet',
  fee: 2000n,
  kind: 'deadman',
};

describe('buildUnsignedSpend: the heir branch is CLTV and must fail closed without a lockTime', () => {
  it('branch "heir" without a positive lockTime is refused BEFORE any signing', async () => {
    await expect(buildUnsignedSpend({ ...base, branch: 'heir' }))
      .rejects.toThrow(/requires a positive lockTime/i);
    await expect(buildUnsignedSpend({ ...base, branch: 'heir', lockTime: 0n }))
      .rejects.toThrow(/requires a positive lockTime/i);
  });

  it('branch "refund" (the pre-I6 label) still gets the same fail-closed check', async () => {
    await expect(buildUnsignedSpend({ ...base, branch: 'refund' }))
      .rejects.toThrow(/requires a positive lockTime/i);
  });

  it('the "heir" synonym is scoped to deadman: an htlc branch "heir" is not a refund', async () => {
    // htlc has no "heir" branch; the label must NOT trigger htlc's refund CLTV
    // requirement (the kind simply has no such branch - the named-key binding /
    // node reject it downstream). Whether the call later fails at the wasm layer
    // is irrelevant here; it must not fail with the deadman CLTV refusal.
    await buildUnsignedSpend({ ...base, kind: 'htlc', branch: 'heir' }).then(
      () => {},
      (e) => expect(String(e && e.message)).not.toMatch(/requires a positive lockTime/i),
    );
  });
});

describe('buildSatisfier: branch "heir" selects the ELSE arm (OP_FALSE), same as "refund"', () => {
  const sig = new Uint8Array(64).fill(7);

  it('"heir" and "refund" build byte-identical satisfiers', () => {
    const heir = buildSatisfier({ kind: 'deadman', branch: 'heir', sig65: sig });
    const refund = buildSatisfier({ kind: 'deadman', branch: 'refund', sig65: sig });
    expect(Array.from(heir)).toEqual(Array.from(refund));
    expect(heir[heir.length - 1]).toBe(OPCODES.OpFalse);
  });

  it('"owner" (and the default) still selects the IF arm (OP_TRUE)', () => {
    const owner = buildSatisfier({ kind: 'deadman', branch: 'owner', sig65: sig });
    expect(owner[owner.length - 1]).toBe(OPCODES.OpTrue);
    const dflt = buildSatisfier({ kind: 'deadman', sig65: sig });
    expect(Array.from(dflt)).toEqual(Array.from(owner));
  });

  it('the "heir" label does not leak into other kinds (htlc "heir" is not a refund)', () => {
    // For htlc, an unknown label falls to the claim arm, which then demands the
    // preimage - proving branchRefund stayed false rather than silently refunding.
    expect(() => buildSatisfier({ kind: 'htlc', branch: 'heir', sig65: sig }))
      .toThrow(/preimage/i);
  });
});

describe('assertSignerForBranch: the honest labels bind to the chain-checked keys', () => {
  // A real deadman redeem shape: OP_IF <owner> OpCheckSig
  // OP_ELSE <lock_daa> OpCheckLockTimeVerify <heir> OpCheckSig OP_ENDIF.
  const OWNER = bytesToHex(schnorr.getPublicKey('11'.repeat(32)));
  const HEIR = bytesToHex(schnorr.getPublicKey('22'.repeat(32)));
  const DEADMAN_REDEEM = `6320${OWNER}ac6702e803b020${HEIR}ac68`;

  it('branch "owner" binds the OWNER key (script index 0)', () => {
    const b = assertSignerForBranch(DEADMAN_REDEEM, 'deadman', 'owner', OWNER);
    expect(b.index).toBe(0);
    expect(b.namedKeyHex).toBe(OWNER);
  });

  it('branch "heir" binds the HEIR key (script index 1)', () => {
    const b = assertSignerForBranch(DEADMAN_REDEEM, 'deadman', 'heir', HEIR);
    expect(b.index).toBe(1);
    expect(b.namedKeyHex).toBe(HEIR);
  });

  it('the wrong key on a branch is refused with the expected key named', () => {
    expect(() => assertSignerForBranch(DEADMAN_REDEEM, 'deadman', 'heir', OWNER))
      .toThrow(/NOT the deadman refund signer/i);
  });
});
