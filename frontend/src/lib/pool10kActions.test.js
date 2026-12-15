import { describe, expect, it } from 'vitest';
import { hexToBytes } from './redeemer/covenantRedeemer.js';
import {
  buyPool,
  claimPool,
  claimWitness,
  commitmentMatches,
  drawIndex,
  openPool,
  poolValue,
  ticketAt,
  unwindPool,
} from './pool10k.js';

describe('the 10,000 KAS draw actions', () => {
  it('keeps the seed in the coin and clears only the creator share', () => {
    const owner = hexToBytes('11'.repeat(32));
    const bought = buyPool(openPool(), owner, 10n);
    expect(bought.fee).toBe(200000000n);
    expect(poolValue(bought)).toBe(bought.seed + bought.prize + bought.fee);
    const claimed = claimPool(bought);
    expect(claimed.fee).toBe(0n);
    expect(claimed.tickets).toBe(bought.tickets);
    expect(claimed.prize).toBe(bought.prize);
    expect(claimWitness()).toHaveLength(1);
  });

  it('returns only the newest purchase', () => {
    const first = hexToBytes('11'.repeat(32));
    const second = hexToBytes('22'.repeat(32));
    const bought = buyPool(buyPool(openPool(), first, 10n), second, 20n);
    const back = unwindPool(bought);
    expect(back.entries).toHaveLength(1);
    expect(back.tickets).toBe(10n);
    expect(back.prize).toBe(10n * 980000000n);
    expect(back.fee).toBe(bought.fee);
  });

  it('names a ticket inside the draw and rejects a wrong secret', () => {
    const secret = hexToBytes('33'.repeat(32));
    const index = drawIndex(secret);
    expect(index >= 0n && index < 1000n).toBe(true);
    expect(drawIndex(secret)).toBe(index);
    expect(commitmentMatches(secret)).toBe(false);
    const owner = hexToBytes('44'.repeat(32));
    const pool = buyPool(openPool(), owner, 1000n);
    pool.entries[0].start = 0n;
    const holder = ticketAt(pool, index);
    expect(holder.owner).toEqual(owner);
  });
});
