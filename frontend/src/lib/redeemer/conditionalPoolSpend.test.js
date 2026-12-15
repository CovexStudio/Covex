import { describe, expect, it } from 'vitest';
import { blake2b } from '@noble/hashes/blake2b';
import { schnorr } from '@noble/curves/secp256k1';
import { bytesToHex } from './covenantRedeemer.js';
import { redeemConditionalPool } from '../composer/redeem.js';
import { parseConditionalPool, poolSettlementPlan } from './conditionalPoolSpend.js';
import { assertSignerForBranch, buildSatisfier, hexToBytes, OPCODES, parseRedeemPubkeys } from './covenantRedeemer.js';

const owner = bytesToHex(schnorr.getPublicKey(new Uint8Array(32).fill(3)));
const feeKey = bytesToHex(schnorr.getPublicKey(new Uint8Array(32).fill(4)));
const preimage = '07'.repeat(16);
const hA = bytesToHex(blake2b(Uint8Array.from(Buffer.from(preimage, 'hex')), { dkLen: 32 }));
const hB = 'ab'.repeat(32);

function ticket(side) {
  return redeemConditionalPool({
    owner, side, hA, hB, feePk: feeKey, feeSompi: 600000, minSequence: 144,
  });
}

describe('conditional pool', () => {
  it('reads the hashes, the fee, and the refund age back out of the script', () => {
    const parsed = parseConditionalPool(bytesToHex(ticket(0)));
    expect(parsed.winHash).toBe(hA);
    expect(parsed.loseHash).toBe(hB);
    expect(parsed.owner).toBe(owner);
    expect(parsed.feeKey).toBe(feeKey);
    expect(parsed.feeSompi).toBe(600000);
    expect(parsed.minSequence).toBe(144);
    const keys = parseRedeemPubkeys(hexToBytes(bytesToHex(ticket(0))), true).map((key) => bytesToHex(key));
    expect(keys.filter((key) => key === feeKey).length).toBeGreaterThan(0);
    expect(assertSignerForBranch(bytesToHex(ticket(0)), 'conditional_pool', 'refund', owner).index).toBe(0);
    const feeIndex = keys.indexOf(feeKey);
    expect(assertSignerForBranch(bytesToHex(ticket(0)), 'conditional_pool', 'concede', feeKey).index).toBe(feeIndex);
    const other = parseConditionalPool(bytesToHex(ticket(1)));
    expect(other.winHash).toBe(hB);
    expect(other.loseHash).toBe(hA);
  });

  it('plans a two-ticket settlement that pays the winner the sum minus the baked fee', () => {
    const plan = poolSettlementPlan({
      mine: { redeemHex: bytesToHex(ticket(0)), txid: '11'.repeat(32), index: 0, amountSompi: 2_000_000n },
      other: { redeemHex: bytesToHex(ticket(1)), txid: '22'.repeat(32), index: 1, amountSompi: 3_000_000n },
      preimageHex: preimage,
      role: 'claim',
    });
    expect(plan.outputSompi).toBe(4_400_000n);
    expect(plan.inputs.map((inp) => inp.role)).toEqual(['claim', 'concede']);
    expect(plan.inputs[0].sighash).toMatch(/^[0-9a-f]{64}$/);
    expect(plan.inputs[0].sighash).not.toBe(plan.inputs[1].sighash);
    expect(plan.dest.startsWith('kaspa:')).toBe(true);
  });

  it('refuses a preimage that opens the other hash', () => {
    expect(() => poolSettlementPlan({
      mine: { redeemHex: bytesToHex(ticket(0)), txid: '11'.repeat(32), index: 0, amountSompi: 2_000_000n },
      other: { redeemHex: bytesToHex(ticket(1)), txid: '22'.repeat(32), index: 1, amountSompi: 3_000_000n },
      preimageHex: '08'.repeat(16),
      role: 'claim',
    })).toThrow(/preimage/);
  });

  it('builds the three witnesses the script consumes', () => {
    const sig = new Uint8Array(64);
    const image = Uint8Array.from(Buffer.from(preimage, 'hex'));
    const claim = buildSatisfier({ kind: 'conditional_pool', branch: 'claim', feeSig65: sig, ownerSig65: sig, preimageBytes: image });
    const concede = buildSatisfier({ kind: 'conditional_pool', branch: 'concede', feeSig65: sig, preimageBytes: image });
    const refund = buildSatisfier({ kind: 'conditional_pool', branch: 'refund', ownerSig65: sig });
    expect(claim[claim.length - 1]).toBe(OPCODES.OpTrue);
    expect(concede.slice(-2)).toEqual(Uint8Array.from([OPCODES.OpTrue, OPCODES.OpFalse]));
    expect(refund.slice(-2)).toEqual(Uint8Array.from([OPCODES.OpFalse, OPCODES.OpFalse]));
  });
});
