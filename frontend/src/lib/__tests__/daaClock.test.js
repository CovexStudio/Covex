import { describe, expect, it } from 'vitest';
import {
  DAA_PER_MINUTE, chargeForMove, countdown, daaToClockText, minutesToDaa, shouldSendTimeoutClaim,
} from '../daaClock.js';

describe('DAA countdowns', () => {
  it('converts minutes and DAA', () => {
    expect(DAA_PER_MINUTE).toBe(600);
    expect(minutesToDaa(10)).toBe(6000);
    expect(minutesToDaa(30)).toBe(18000);
    // covexbot 2026-11-30: format at the nominal 10 per second (display uses the measured rate).
    expect(daaToClockText(6000, 10)).toBe('10:00');
    expect(daaToClockText(18000, 10)).toBe('30:00');
    expect(daaToClockText(36005, 10)).toBe('1:00:00');
    expect(daaToClockText(-5, 10)).toBe('0:00');
  });

  it('runs the side to move down from the coin age', () => {
    expect(countdown({ remainingDaa: 6000, coinDaa: 1000, nowDaa: 4000 })).toEqual({ ageDaa: 3000, leftDaa: 3000, expired: false, claimableAtDaa: 7000 });
    expect(countdown({ remainingDaa: 6000, coinDaa: 1000, nowDaa: 7000 }).expired).toBe(true);
    expect(countdown({ remainingDaa: 6000, coinDaa: 0, nowDaa: 7000 }).expired).toBe(false);
  });

  it('sends the timeout claim once, a margin after the deadline', () => {
    const base = { remainingDaa: 6000, coinDaa: 1000, coinId: 'c1' };
    expect(shouldSendTimeoutClaim({ ...base, nowDaa: 7005 })).toBe(false);
    expect(shouldSendTimeoutClaim({ ...base, nowDaa: 7010 })).toBe(true);
    expect(shouldSendTimeoutClaim({ ...base, nowDaa: 9000, sentForCoin: 'c1' })).toBe(false);
    expect(shouldSendTimeoutClaim({ ...base, coinId: '', nowDaa: 9000 })).toBe(false);
  });

  it('charges a mover the full coin age and refuses a move after time runs out', () => {
    expect(chargeForMove({ remainingDaa: 6000, coinDaa: 1000, nowDaa: 1600 })).toEqual({ ok: true, elapsedDaa: 600, leftAfterDaa: 5400 });
    const late = chargeForMove({ remainingDaa: 6000, coinDaa: 1000, nowDaa: 7000 });
    expect(late.ok).toBe(false);
    expect(late.reason).not.toMatch(/[\u2013\u2014]/);
  });
});
