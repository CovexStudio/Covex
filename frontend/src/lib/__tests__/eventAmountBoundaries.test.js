import { describe, expect, it } from 'vitest';
import { kasText as display } from '../covenantGames.js';
import { kasToSompi as crowd } from '../crowdEntry.js';
import { kasToSompi as pool } from '../pool/spend.js';
import { kasToSompi as manage } from '../platform/manageHelpers.js';
import { kasToSompiExact as extension } from '../extPay.js';
import { fundText } from '../../sites/siteKinds.js';

describe('exact event amounts', () => {
  it('keeps eight decimal places on tiny coins and deposits with move fees', () => {
    expect(display('1')).toBe('0.00000001 KAS');
    expect(display('9007199254740993')).toBe('90,071,992.54740993 KAS');
    expect(display(9007199254740992)).toBe('');
    expect(fundText('connect4', { amountKas: '10.00000001' }, { limits: { gas_sompi: '3' } }))
      .toBe('10.00000004 KAS (deposit plus 0.00000003 KAS for move fees)');
    expect(fundText('dead_switch', { amountKas: '1e-8' })).not.toMatch(/[0-9]/);
  });
  for (const [label, parse] of Object.entries({ pool, manage, extension })) {
    it('checks decimal range and shape in ' + label, () => {
      expect(parse('0.00000001')).toBe(1n);
      for (const bad of ['1e1', '0.000000001', '184467440737.09551616', ['1'], true]) {
        expect(() => parse(bad)).toThrow();
      }
    });
  }
  it('does not compile a crowd deposit beyond the signed script integer range', () => {
    expect(crowd('92233720368.54775807')).toBe(9223372036854775807n);
    expect(crowd('92233720368.54775808')).toBeNull();
  });
});
