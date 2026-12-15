import { readFileSync } from 'node:fs';
import { blake2b } from '@noble/hashes/blake2b';
import { describe, expect, it } from 'vitest';
import { compilePool, settleSompi, xonlyFromSecret } from './script.js';
import { resolvePoolGolden } from '../testPinnedBinaries.js';

const POOL_GOLDEN = resolvePoolGolden();

const KAS = 100_000_000n;

function key(secret) {
  const raw = new Uint8Array(32);
  raw[31] = secret;
  return xonlyFromSecret(raw);
}

function rates() {
  return { feeBps: 200, cushionBps: 5000, operatorBps: 2500, treasuryBps: 2500 };
}

function specimen() {
  return [
    { owner: key(1), side: 0, stake: 100n * KAS, extra: 0n },
    { owner: key(2), side: 1, stake: 50n * KAS, extra: 50n * KAS },
    { owner: key(3), side: 1, stake: 100n * KAS, extra: 0n },
  ];
}

function terms() {
  return {
    positions: specimen(),
    hA: new Uint8Array(32).fill(3),
    hB: new Uint8Array(32).fill(4),
    deadlineDaa: 474_000_000n,
    rates: rates(),
    feeKey: key(10),
    operatorKey: key(11),
    treasuryKey: key(12),
  };
}

describe('two-outcome pool script', () => {
  it('pays 147 when the extra stake resolves and 25 when it fails', () => {
    const won = settleSompi(specimen(), 1, rates());
    expect(won.total).toBe(300n * KAS);
    expect(won.fee).toBe(6n * KAS);
    expect(won.lines[1].returned).toBe(147n * KAS);
    expect(won.lines[1].operator).toBe(0n);
    const lost = settleSompi(specimen(), 0, rates());
    expect(lost.lines[1].returned).toBe(25n * KAS);
    expect(lost.lines[1].operator).toBe(1_250_000_000n);
    expect(lost.lines[1].treasury).toBe(1_250_000_000n);
    expect(lost.lines[0].returned).toBe(244n * KAS);
  });

  it('returns the refund pool to its owner and keeps the larger share', () => {
    const full = { feeBps: 200, cushionBps: 10000, operatorBps: 0, treasuryBps: 0 };
    const won = settleSompi(specimen(), 1, full);
    const lost = settleSompi(specimen(), 0, full);
    expect(won.lines[1].returned).toBe(147n * KAS);
    expect(lost.lines[0].returned).toBe(244n * KAS);
    expect(lost.lines[1].returned).toBe(50n * KAS);
    expect(lost.lines[1].operator).toBe(0n);
    expect(lost.lines[1].treasury).toBe(0n);
    const simple = settleSompi([
      { owner: key(1), side: 0, stake: 100n * KAS, extra: 0n },
      { owner: key(2), side: 1, stake: 50n * KAS, extra: 50n * KAS },
    ], 1, full);
    const simpleLost = settleSompi([
      { owner: key(1), side: 0, stake: 100n * KAS, extra: 0n },
      { owner: key(2), side: 1, stake: 50n * KAS, extra: 50n * KAS },
    ], 0, full);
    expect(simple.lines[1].returned).toBe(196n * KAS);
    expect(simpleLost.lines[1].returned).toBe(50n * KAS);
    expect(simpleLost.lines[0].returned).toBe(146n * KAS);
  });

  it('haircuts the resolving side when the fee is larger than the losing stake', () => {
    const plan = settleSompi([
      { side: 0, stake: 10n, extra: 0n },
      { side: 1, stake: 1000n, extra: 0n },
    ], 1, { feeBps: 1000, cushionBps: 5000, operatorBps: 2500, treasuryBps: 2500 });
    expect(plan.fee).toBe(101n);
    expect(plan.lines[1].returned).toBe(909n);
    expect(plan.lines[0].returned).toBe(0n);
  });

  it('holds eight positions and rejects a ninth, a bad split, and an immediate deadline', () => {
    const rows = [];
    for (let n = 1; n <= 8; n += 1) {
      rows.push({ side: n % 2 === 0 ? 1 : 0, stake: 10n * KAS, extra: 0n });
    }
    expect(settleSompi(rows, 0, rates()).total).toBe(80n * KAS);
    rows.push({ side: 0, stake: 10n * KAS, extra: 0n });
    expect(() => settleSompi(rows, 0, rates())).toThrow(/at most 8/);
    expect(() => settleSompi(specimen(), 1, { ...rates(), treasuryBps: 2400 })).toThrow(/100 percent/);
    expect(() => compilePool({ ...terms(), hB: new Uint8Array(32).fill(3) })).toThrow(/same/);
    expect(() => compilePool({ ...terms(), deadlineDaa: 9_000_000_000n })).toThrow(/immediate/);
  });

  it.skipIf(!POOL_GOLDEN)('builds the same redeem bytes as the Rust builder', () => {
    const golden = JSON.parse(readFileSync(POOL_GOLDEN, 'utf8'));
    const built = compilePool(terms());
    expect(built.coins.map((coin) => coin.amount.toString())).toEqual(golden.coins.map(String));
    expect(built.settleFee.toString()).toBe(String(golden.settle_fee));
    expect(built.refundFee.toString()).toBe(String(golden.refund_fee));
    expect(built.outputs[1].map((row) => row.amount.toString())).toEqual(golden.side_b.map(String));
    expect(built.redeemHex).toBe(golden.redeem_hex);
    const secret = new Uint8Array(32).fill(9);
    const digest = blake2b(secret, { dkLen: 32 });
    expect(Buffer.from(digest).toString('hex')).toHaveLength(64);
  });
});
