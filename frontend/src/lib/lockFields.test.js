import { describe, expect, it } from 'vitest';
import { checkedDelay, lockDeadline, maxLockStake, readLockBalance, relativeBlocks } from './lockFields.js';
import { checkFutureLock } from '../components/useLockReview.js';

describe('lock amounts and timing', () => {
  it('uses the entire relative delay or refuses it, including narrower forms', () => {
    for (const bad of [null, true, '', 0, '-1', '22.9', '1e6', '123blocks', 0x100000000]) {
      expect(() => relativeBlocks(bad)).toThrow();
    }
    expect(relativeBlocks('4294967295')).toBe(0xffffffff);
    expect(() => relativeBlocks(65536, 65535)).toThrow();
    expect(() => checkedDelay({ kind: 'htlc', lock_daa: 4294967296 })).not.toThrow();
    expect(() => checkedDelay({ kind: 'relative_timelock', lock_daa: 4294967296 })).toThrow();
  });
  it('computes an exact absolute lock from a live tip and rechecks the deadline', () => {
    expect(lockDeadline(1, '1.9')).toBeNull();
    expect(lockDeadline(Number.MAX_SAFE_INTEGER, 1)).toBeNull();
    expect(lockDeadline(101, '308')).toBe(409);
    const live = { state:'live', network:'mainnet', nowDaa:408, fetchedAtMs:Date.now() };
    expect(() => checkFutureLock(live, 'mainnet', 409)).not.toThrow();
    for (const stale of [{nowDaa:409}, {network:'testnet-12'}, {expiresAt:1}, {state:'unavailable'}]) {
      expect(() => checkFutureLock({...live,...stale}, 'mainnet', 409)).toThrow();
    }
  });
  it('refuses rounded, malformed, contradictory or stale balance responses', () => {
    for (const bad of [{balance:2**53}, {balance:'0.3'}, {balance:null}, {balance:'9001',balance_sompi:9002},
      {balance:42,address:'previous'}, {balance:42,network:'testnet-12'}, {balance:42,success:false}]) {
      expect(readLockBalance(bad, 'current', 'mainnet')).toBeNull();
    }
    expect(readLockBalance({balance:'42',balance_sompi:42}, 'current', 'mainnet')).toBe(42n);
  });
  it('preserves the last sompi when reserving fee headroom', () => {
    expect(maxLockStake(100001n)).toBe('0.00000001');
    expect(maxLockStake(9007199254840991n)).toBe('90071992.54740991');
    expect(() => maxLockStake(9007199254840992n)).toThrow();
    expect(() => maxLockStake(100000n)).toThrow();
  });
});
