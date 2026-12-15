import { blake2b } from '@noble/hashes/blake2b';
import { describe, expect, it } from 'vitest';
import { NOT_COMPILED, outcomeForSecret, settlePool, termsFromReceipt } from './terms.js';
import { addPosition, listPools, openPool } from './store.js';

function hex(bytes) {
  return [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

const id = 'ab'.repeat(32);
const hashA = '11'.repeat(32);
const hashB = '22'.repeat(32);

describe('two-outcome pool terms', () => {
  it('accepts a scheduled receipt and does not deploy', () => {
    const terms = termsFromReceipt({
      request_id: id,
      question: 'Side A resolves',
      outcomes: ['Side A', 'Side B'],
      hashlocks: [hashA, hashB],
      deadline_daa: 474_000_000,
    });
    expect(terms.kind).toBe('two_outcome_pool');
    expect(terms.hashes).toEqual([hashA, hashB]);
    expect(terms.deadlineDaa).toBe(474_000_000);
    expect(terms.deployable).toBe(false);
    expect(terms.reason).toBe(NOT_COMPILED);
  });

  it('refuses an immediate request and a one-outcome receipt', () => {
    const base = { request_id: id, outcomes: ['Side A', 'Side B'], hashlocks: [hashA, hashB] };
    expect(() => termsFromReceipt({ ...base, deadline_daa: 9_000_000_000 })).toThrow(/Schedule the resolution/);
    expect(() => termsFromReceipt({ ...base, outcomes: ['Only one'], deadline_daa: 10 })).toThrow(/exactly two/);
  });

  it('takes the fee from the losing stake and conserves the coins', () => {
    const plan = settlePool([
      { side: 0, stake: 100, max: 0 },
      { side: 1, stake: 50, max: 50 },
      { side: 1, stake: 100, max: 0 },
    ], 1);
    expect(plan.total).toBe(300);
    expect(plan.fee).toBe(6);
    expect(plan.lines[1].returned).toBe(147);
    expect(plan.conserved).toBe(true);
    expect(plan.deployable).toBe(false);
    const failed = settlePool([
      { side: 0, stake: 100, max: 0 },
      { side: 1, stake: 50, max: 50 },
      { side: 1, stake: 100, max: 0 },
    ], 0);
    expect(failed.lines[1].returned).toBe(25);
    expect(failed.lines[1].operator).toBe(12.5);
    expect(failed.lines[1].treasury).toBe(12.5);
    expect(failed.conserved).toBe(true);
  });

  it('selects the outcome whose hash is blake2b of the secret', () => {
    const secret = '33'.repeat(32);
    const bytes = Uint8Array.from(secret.match(/../g).map((pair) => Number.parseInt(pair, 16)));
    const digest = hex(blake2b(bytes, { dkLen: 32 }));
    expect(outcomeForSecret(secret, [hashA, digest])).toBe(1);
    expect(() => outcomeForSecret(secret, [hashA, hashB])).toThrow(/does not match/);
  });

  it('keeps more than one pool on the browser', () => {
    const storage = { box: new Map(), getItem(k) { return this.box.get(k) ?? null; }, setItem(k, v) { this.box.set(k, v); } };
    const base = termsFromReceipt({
      request_id: id,
      outcomes: ['Side A', 'Side B'],
      hashlocks: [hashA, hashB],
      deadline_daa: 474_000_000,
    });
    openPool({ ...base, id: 'one', positions: [] }, storage);
    openPool({ ...base, id: 'two', requestId: 'cd'.repeat(32), positions: [] }, storage);
    addPosition('one', { side: 1, stake: 5, extra: 1, owner: 'kaspa:example' }, storage);
    const pools = listPools(storage);
    expect(pools).toHaveLength(2);
    expect(pools.find((pool) => pool.id === 'one').positions).toHaveLength(1);
  });
});
