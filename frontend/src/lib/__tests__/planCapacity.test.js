import { describe, it, expect } from 'vitest';
import { storageBytes, storageMb, capacityPlan, formatDecimalBytes, walletCapacity } from '../planCapacity.js';

describe('decimal storage quotas', () => {
  it.each([[5,'FREE','BUILDER'],[25,'BUILDER','PRO'],[125,'PRO','MAX'],[500,'MAX',undefined]])('preserves a byte at %s MB', (mb, at, next) => {
    const bytes = mb * 1000000;
    expect(capacityPlan(bytes).plan.id).toBe(at);
    expect(capacityPlan(bytes + 1).plan?.id).toBe(next);
    expect(storageBytes(storageMb(bytes + 1))).toBe(bytes + 1);
    expect(storageBytes(storageMb(bytes - 1))).toBe(bytes - 1);
    expect(formatDecimalBytes(bytes)).toBe(mb+' MB');
    expect(formatDecimalBytes(bytes + 1)).toBe(mb+'.000001 MB');
    expect(formatDecimalBytes(bytes - 1)).toBe((mb-1)+'.999999 MB');
  });
  it('distinguishes a one-byte overage from zero and refuses imprecise quantities', () => {
    expect(formatDecimalBytes(0)).toBe('0 bytes');
    expect(formatDecimalBytes(1)).toBe('1 byte');
    expect(formatDecimalBytes(1234)).toBe((1234).toLocaleString()+' bytes');
    for (const bad of [false,null,NaN,Infinity,-1,.1,2**53]) expect(formatDecimalBytes(bad)).toBe('Unavailable');
  });
  it('counts active reservations and requires a complete current mainnet wallet snapshot', () => {
    const snapshot={ok:true,address:'A',network:'mainnet',tier:'FREE',used_bytes:5000000,quota_bytes:5000000,reserved_bytes:1};
    const checked=walletCapacity(snapshot,'A');
    expect(checked.committed).toBe(5000001);
    expect(capacityPlan(checked.committed).plan.id).toBe('BUILDER');
    for (const wrong of [
      {ok:false},{address:'B'},{address:undefined},{network:'testnet'},{network:undefined},
      {used_bytes:'5'}, {used_bytes:null}, {used_bytes:-1},{reserved_bytes:.5},
      {quota_bytes:4999999},{tier:'MAX'}, {used_bytes:Number.MAX_SAFE_INTEGER},
    ]) expect(walletCapacity({...snapshot,...wrong},'A')).toBeNull();
  });
  it.each(['', ' ', '-1', '+1', 'Infinity', '5abc', '1e10', '1,000.5', '.0000001', '1..0', '9007199254740991', '5.0000001'])('refuses partial or unsafe amounts %j', v => {
    expect(storageBytes(v)).toBeNull();
  });
  it('accepts a decimal comma and calculates a real excess, including a one-byte overage', () => {
    expect(storageBytes('0,000001')).toBe(1);
    expect(capacityPlan(storageBytes('500.000001'))).toEqual({plan:null,overMaxBytes:1});
    expect(storageBytes('.5')).toBe(500000);
    expect(storageBytes('0')).toBe(0);
    expect(capacityPlan(null)).toBeNull();
  });
});
