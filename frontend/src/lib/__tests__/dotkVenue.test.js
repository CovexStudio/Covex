import { describe, expect, it } from 'vitest';
import {
  DUST_SOMPI,
  NAMES_HALL_CREATOR_ADDRESS,
  NAMES_HALL_CREATOR_XONLY,
  POSTED_TIERS,
  REGISTRATION_BUFFER,
  VENUE_KAS,
  VENUE_MASS_FEE_SOMPI,
  VENUE_SCRIPT_HEX,
  VENUE_SOMPI,
  injectVenueOutput,
  namesHallPath,
  postedKasFromGenesis,
  postedTiersFromGenesis,
  venueLine,
  venueScriptHexFromAddress,
} from '../dotkVenue.js';

function assembledWithChange(changeSompi) {
  return {
    changeIndex: 2,
    tx: {
      version: 1,
      inputs: [{ previousOutpoint: { transactionId: 'aa'.repeat(32), index: 0 } }],
      outputs: [
        { value: 200_000_000n, scriptPublicKey: `aa20${'11'.repeat(32)}87`, scriptVersion: 0, covenant: { authorizingInput: 0, covenantId: 'ee' } },
        { value: 4_000_000_000n, scriptPublicKey: `20${'22'.repeat(32)}ac`, scriptVersion: 0 },
        { value: changeSompi, scriptPublicKey: `20${'33'.repeat(32)}ac`, scriptVersion: 0 },
      ],
    },
  };
}

describe('names hall venue', () => {
  it('recognises the nested hall path and leaves Covex /developers alone', () => {
    expect(namesHallPath('/names')).toBe(true);
    expect(namesHallPath('/names/')).toBe(true);
    expect(namesHallPath('/names/kaspa')).toBe(true);
    expect(namesHallPath('/names/developers')).toBe(true);
    expect(namesHallPath('/developers')).toBe(false);
    expect(namesHallPath('/namespace')).toBe(false);
    expect(namesHallPath('/')).toBe(false);
  });

  it('takes 1 KAS from change and leaves the deed and destfund seats', () => {
    const next = injectVenueOutput(assembledWithChange(150_000_000n));
    expect(next.tx.outputs[0].value).toBe(200_000_000n);
    expect(next.tx.outputs[0].covenant.covenantId).toBe('ee');
    expect(next.tx.outputs[1].value).toBe(4_000_000_000n);
    expect(next.tx.outputs[2].value).toBe(VENUE_SOMPI);
    expect(next.tx.outputs[2].scriptPublicKey).toBe(VENUE_SCRIPT_HEX);
    expect(next.tx.outputs[2].scriptPublicKey).toBe(`20${NAMES_HALL_CREATOR_XONLY}ac`);
    expect(next.tx.outputs[3].value).toBe(150_000_000n - VENUE_SOMPI - VENUE_MASS_FEE_SOMPI);
    expect(next.changeIndex).toBe(3);
  });

  it('refuses a reveal that cannot pay the page creator from change', () => {
    expect(() => injectVenueOutput(assembledWithChange(VENUE_SOMPI))).toThrow(/1 extra KAS/);
    expect(() => injectVenueOutput({ tx: { outputs: [{ value: 1n }, { value: 1n }] }, changeIndex: -1 })).toThrow(/no change/);
  });

  it('keeps a 1.2 KAS registration buffer and writes the creator address in the venue line', () => {
    expect(REGISTRATION_BUFFER).toBe(120_000_000n);
    expect(VENUE_KAS).toBe(1);
    expect(DUST_SOMPI).toBe(2_000_000n);
    expect(NAMES_HALL_CREATOR_ADDRESS).toBe('kaspa:qzy92k0zrazjjlahckaqlkt00xavrlr6kmms4fxtwm95adrsphmjv2wd2eszv');
    expect(venueLine()).toContain(NAMES_HALL_CREATOR_ADDRESS);
    expect(venueLine()).toContain('live .k registry still receives the posted tier in full');
  });

  it('reads posted length fees from the live genesis bundle', () => {
    const params = {
      fee_1ch: 399800000000,
      fee_2ch: 199800000000,
      fee_3ch: 99800000000,
      fee_4ch: 24800000000,
      fee_5plus: 3800000000,
      bond: 100000000,
      gap_value: 100000000,
    };
    expect(postedTiersFromGenesis(params).map((row) => row.priceKas)).toEqual([40, 250, 1000, 2000, 4000]);
    expect(postedKasFromGenesis('xyzabc', params)).toBe(40);
    expect(postedKasFromGenesis('abcd', params)).toBe(250);
    expect(postedKasFromGenesis('k', params)).toBe(4000);
    expect(postedTiersFromGenesis(null)).toEqual(POSTED_TIERS);
  });

  it('pays a Studio page creator that is not the default hall wallet', () => {
    const other = 'kaspa:qzndvzfdmma2q9zce0fszuencaqpjlds5h09xngrhkj0qav92rtzswaygcmk4';
    const script = venueScriptHexFromAddress(other);
    expect(script).toMatch(/^20[0-9a-f]{64}ac$/);
    expect(script).not.toBe(VENUE_SCRIPT_HEX);
    const next = injectVenueOutput(assembledWithChange(150_000_000n), other);
    expect(next.tx.outputs[2].value).toBe(VENUE_SOMPI);
    expect(next.tx.outputs[2].scriptPublicKey).toBe(script);
    expect(venueLine(other)).toContain(other);
  });
});
