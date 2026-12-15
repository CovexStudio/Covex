import { describe, expect, it } from 'vitest';
import { HOUSE_COVENANT_IDS, HOUSE_CREATOR_ADDRESSES, bareCovenantId, isHouseCovenant } from '../houseCovenants.js';

// Owner t5u, 2026-11-23: hide these two old personal locks from Explore by id
// only. Their /covenant/:id pages still show Claim and Recover.
const SECRET_OR_REFUND = 'cdbc5b9dd81b0bfc0b15e63e7dc5319093677f6c23d60e22e1fe3798fc081cf4';
const TIME_LOCK = '554f84fb36e9a504e2d59b87d1f5c234d2f4dc662df3e1243c5eb607abf9c976';
// HANDOVER named 026c8d70 as "Secret or refund". That id is the ATH hold
// transaction, a different covenant. This hide must not include it.
const ATH_HOLD = '026c8d708704f40ff5b02bb155d32d30433e07c49842c87ead26189628670679';
const OWNER_CREATOR = 'kaspa:qq3kvju22l9zhna67eqpm9r4f322a7qk50udvchf4smrpdnet9fuy535sr97j';

describe('house list hides the two owner cards by id only', () => {
  it('treats the two ids, with or without an output index, as house rows', () => {
    expect(HOUSE_COVENANT_IDS.has(SECRET_OR_REFUND)).toBe(true);
    expect(HOUSE_COVENANT_IDS.has(TIME_LOCK)).toBe(true);
    expect(isHouseCovenant({ tx_id: `${SECRET_OR_REFUND}:0` })).toBe(true);
    expect(isHouseCovenant({ id: TIME_LOCK })).toBe(true);
    expect(bareCovenantId(`${SECRET_OR_REFUND}:0`)).toBe(SECRET_OR_REFUND);
  });

  it('does not hide the ATH hold id or the cards creator wallet', () => {
    expect(HOUSE_COVENANT_IDS.has(ATH_HOLD)).toBe(false);
    expect(isHouseCovenant({ tx_id: ATH_HOLD })).toBe(false);
    expect(HOUSE_CREATOR_ADDRESSES.has(OWNER_CREATOR)).toBe(false);
    expect(isHouseCovenant({ tx_id: 'ab'.repeat(32), creator_addr: OWNER_CREATOR })).toBe(false);
  });
});
