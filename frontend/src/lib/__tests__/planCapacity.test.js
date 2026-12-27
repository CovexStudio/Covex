import { describe, it, expect } from 'vitest';
import { storageBytes, storageMb, capacityPlan } from '../planCapacity.js';

describe('decimal storage quotas', () => {
  it.each([[5,'FREE','BUILDER'],[25,'BUILDER','PRO'],[125,'PRO','MAX'],[500,'MAX',undefined]])('preserves a byte at %s MB', (mb, at, next) => {
    const bytes = mb * 1000000;
    expect(capacityPlan(bytes).plan.id).toBe(at);
    expect(capacityPlan(bytes + 1).plan?.id).toBe(next);
    expect(storageBytes(storageMb(bytes + 1))).toBe(bytes + 1);
    expect(storageBytes(storageMb(bytes - 1))).toBe(bytes - 1);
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
