import { describe, it, expect } from 'vitest';
import { isSessionOnlyPlan } from '../txSign.js';

const S = 'a'.repeat(64);
const W = 'b'.repeat(64);
const keys = new Set([S]);

describe('isSessionOnlyPlan', () => {
  it('is false for a plan whose inputs carry no signature slots (wallet funds it)', () => {
    expect(isSessionOnlyPlan({ inputs: [{ sig_slots: [] }] }, keys)).toBe(false);
    expect(isSessionOnlyPlan({ inputs: [{}] }, keys)).toBe(false);
  });
  it('is true when every slot is a session key', () => {
    expect(isSessionOnlyPlan({ inputs: [{ sig_slots: [{ signer: S.toUpperCase() }] }, { sig_slots: [] }] }, keys)).toBe(true);
  });
  it('is false when any slot is the wallet', () => {
    expect(isSessionOnlyPlan({ inputs: [{ sig_slots: [{ signer: S }, { signer: W }] }] }, keys)).toBe(false);
  });
  it('is false for a plan with no inputs', () => {
    expect(isSessionOnlyPlan({ inputs: [] }, keys)).toBe(false);
    expect(isSessionOnlyPlan(null, keys)).toBe(false);
  });
});
