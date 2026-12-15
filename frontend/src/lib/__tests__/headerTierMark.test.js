import { describe, expect, it } from 'vitest';
import { headerTierMark } from '../paidStatus';

const ACTIVE_MAX = {
  status: 'active',
  highest_tier: 'MAX',
  expires_at_iso: '2026-10-14T06:41:06Z',
  expires_in_secs: 693657,
  validity_secs: 2592000,
};

describe('headerTierMark', () => {
  it('renders the served day for an active tier', () => {
    expect(headerTierMark(ACTIVE_MAX)).toEqual({
      tier: 'MAX',
      day: '2026-10-14',
      label: 'MAX until 2026-10-14',
      token: 'MAX-until-2026-10-14',
    });
  });

  it('renders nothing when the server did not name an instant', () => {
    expect(headerTierMark({ status: 'active', highest_tier: 'MAX' })).toBeNull();
  });

  it('renders nothing for free, lapsed, unavailable, and an unasked wallet', () => {
    expect(headerTierMark({ status: 'free', highest_tier: null })).toBeNull();
    expect(headerTierMark({
      status: 'lapsed',
      lapsed_tier: 'MAX',
      expires_at_iso: '2026-10-14T06:41:06Z',
    })).toBeNull();
    expect(headerTierMark({ status: 'unavailable', error: 'paid status is temporarily unavailable' })).toBeNull();
    expect(headerTierMark(null)).toBeNull();
  });
});
