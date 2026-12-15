import { describe, expect, it } from 'vitest';
import { keyHex, sameKey } from '../keyHex.js';
import { eventStepBody } from '../eventSteps.js';

const HEX = '0c'.repeat(16) + 'fa'.repeat(16);
const BYTES = HEX.match(/../g).map((h) => parseInt(h, 16));

describe('keyHex', () => {
  it('reads byte lists, comma strings, Uint8Array and hex the same way', () => {
    expect(keyHex(BYTES)).toBe(HEX);
    expect(keyHex(BYTES.join(','))).toBe(HEX);
    expect(keyHex(Uint8Array.from(BYTES))).toBe(HEX);
    expect(keyHex(HEX.toUpperCase())).toBe(HEX);
    expect(keyHex(null)).toBe('');
    expect(sameKey(BYTES, HEX)).toBe(true);
    expect(sameKey('', '')).toBe(false);
  });
});

describe('return_seed pays init_owner given as bytes', () => {
  const coin = { tx_id: 'ab'.repeat(32), index: 0, value_sompi: 50000000 };
  for (const kind of ['guess_cent', 'guess_pips']) {
    it(kind, () => {
      const row = { covenant_id: 'cd'.repeat(32), redeem_hex: '00', current_coin: coin, state: { phase: 0, pool: 10 }, ctor_values: { init_owner: BYTES, init_pool: 10, stake: 10, fee_bps: 200, finalize_daa: 1, pay_daa: 1 } };
      const body = eventStepBody(kind, row, 'return_seed');
      expect(body.outputs[0].script_public_key_hex).toBe(`20${HEX}ac`);
    });
  }
});
