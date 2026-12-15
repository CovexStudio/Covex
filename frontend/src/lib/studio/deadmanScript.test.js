import { describe, expect, it } from 'vitest';
import { deadmanRedeemHex, lockDaaFromDays, p2shAddressFromRedeem } from './deadmanScript';

// Captured from covex.studio prepare-deploy kind=deadman on 2026-09-24.
// The hex is byte-identical to the redeem the backend broadcast.
const OWNER = 'a6d6092ddefaa01458cbd3017333c740197db0a5de534d03bda4f0758550d628';
const HEIR = 'a8e95e1374e09dd234caa38ed5e5611392818c7c06dcdd64ae84591f465d4a08';
const LOCK = 549113441;

describe('deadmanScript', () => {
  it('matches the redeem script the live Studio deploy broadcasts', () => {
    expect(deadmanRedeemHex(OWNER, HEIR, LOCK)).toBe(
      '6320a6d6092ddefaa01458cbd3017333c740197db0a5de534d03bda4f0758550d628ac670461ceba20b020a8e95e1374e09dd234caa38ed5e5611392818c7c06dcdd64ae84591f465d4a08ac68',
    );
  });

  it('encodes that script as the P2SH address the deploy returned', () => {
    const hex = deadmanRedeemHex(OWNER, HEIR, LOCK);
    const bytes = Uint8Array.from(hex.match(/../g).map((b) => parseInt(b, 16)));
    expect(p2shAddressFromRedeem(bytes)).toBe(
      'kaspa:pzhaqsv3r7ngsp039y4aww4w8hjjw8mkamlhe7fpkycaazy0eevyxyp859xgn',
    );
  });

  it('turns a day count into a DAA deadline about 10 blocks per second', () => {
    expect(lockDaaFromDays(548249441, 1)).toBe(549113441);
  });
});
