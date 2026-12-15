import { describe, expect, it } from 'vitest';
import { blake2b } from '@noble/hashes/blake2b';
import { schnorr } from '@noble/curves/secp256k1';
import { bytesToHex, buildSatisfier, assertSignerForBranch, OPCODES } from './covenantRedeemer.js';
import { redeemParimutuelBid } from '../composer/redeem.js';
import { parseParimutuel, parimutuelSettlementPlan } from './parimutuelSpend.js';

const yesKey = bytesToHex(schnorr.getPublicKey(new Uint8Array(32).fill(5)));
const noKey = bytesToHex(schnorr.getPublicKey(new Uint8Array(32).fill(6)));
const feeKey = bytesToHex(schnorr.getPublicKey(new Uint8Array(32).fill(7)));
const ownerKey = bytesToHex(schnorr.getPublicKey(new Uint8Array(32).fill(8)));
const preimage = '09'.repeat(16);
const hA = bytesToHex(blake2b(Uint8Array.from(Buffer.from(preimage, 'hex')), { dkLen: 32 }));
const hB = 'cd'.repeat(32);

function ticket(owner) {
  return bytesToHex(redeemParimutuelBid({
    owner,
    h_a: hA,
    h_b: hB,
    yes: [{ xonly: yesKey, stake: 50_000_000 }],
    no: [{ xonly: noKey, stake: 50_000_000 }],
    fee_bps: 200,
    tx_fee_sompi: 1_000_000,
    fee_pk: feeKey,
    min_sequence: 144,
  }));
}

describe('parimutuel ticket', () => {
  it('reads the roster, the fee output, and the refund age', () => {
    const parsed = parseParimutuel(ticket(yesKey));
    expect(parsed.hA).toBe(hA);
    expect(parsed.hB).toBe(hB);
    expect(parsed.owner).toBe(yesKey);
    expect(parsed.minSequence).toBe(144);
    expect(parsed.yes).toEqual([{ key: yesKey, payout: 97_000_000, stake: 50_000_000 }]);
    expect(parsed.no[0].key).toBe(noKey);
    expect(parsed.fee).toEqual({ key: feeKey, amount: 2_000_000 });
  });

  it('plans a settle that pays the YES key and the fee key', () => {
    const plan = parimutuelSettlementPlan({
      redeemHex: ticket(yesKey),
      preimageHex: preimage,
      tickets: [
        { redeemHex: ticket(yesKey), txid: '11'.repeat(32), index: 0, amountSompi: 50_000_000n },
        { redeemHex: ticket(noKey), txid: '22'.repeat(32), index: 0, amountSompi: 50_000_000n },
      ],
    });
    expect(plan.yesWon).toBe(true);
    expect(plan.outputs.map((out) => out.key)).toEqual([yesKey, feeKey]);
    expect(plan.inputs).toHaveLength(2);
    expect(plan.inputs[0].sighash).not.toBe(plan.inputs[1].sighash);
    const reversed = parimutuelSettlementPlan({
      redeemHex: ticket(yesKey),
      preimageHex: preimage,
      tickets: [
        { redeemHex: ticket(noKey), txid: '22'.repeat(32), index: 0, amountSompi: 50_000_000n },
        { redeemHex: ticket(yesKey), txid: '11'.repeat(32), index: 0, amountSompi: 50_000_000n },
      ],
    });
    expect(reversed.inputs.map((inp) => inp.transactionId)).toEqual(['11'.repeat(32), '22'.repeat(32)]);
  });

  it('binds the refund to the owner, which is the last checksig in the script', () => {
    const hex = ticket(ownerKey);
    expect(assertSignerForBranch(hex, 'parimutuel_bid', 'refund', ownerKey).namedKeyHex).toBe(ownerKey);
    expect(assertSignerForBranch(hex, 'parimutuel_bid', 'refund', ownerKey).index).toBeGreaterThan(0);
    expect(() => assertSignerForBranch(hex, 'parimutuel_bid', 'refund', yesKey)).toThrow(/NOT the parimutuel_bid/);
    expect(() => assertSignerForBranch(hex, 'parimutuel_bid', 'settle', ownerKey)).toThrow(/no branch/);
  });

  it('builds a settle witness with no signature and a refund witness with one', () => {
    const image = Uint8Array.from(Buffer.from(preimage, 'hex'));
    const settle = buildSatisfier({ kind: 'parimutuel_bid', branch: 'settle', preimageBytes: image });
    const refund = buildSatisfier({ kind: 'parimutuel_bid', branch: 'refund', ownerSig65: new Uint8Array(64) });
    expect(settle[settle.length - 1]).toBe(OPCODES.OpTrue);
    expect(refund[refund.length - 1]).toBe(OPCODES.OpFalse);
  });
});
