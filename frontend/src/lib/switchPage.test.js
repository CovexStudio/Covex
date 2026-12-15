import { describe, expect, it } from 'vitest';
import { parseSwitchKas, parseSwitchLockDaa, readSwitchBoard, DAA_PER_DAY } from './switchPage.js';

describe('switch board helpers', () => {
  it('parses KAS amounts and refuses a sub-1 KAS lock', () => {
    expect(parseSwitchKas('2.5')).toBe(2.5);
    expect(() => parseSwitchKas('0.5')).toThrow(/1 KAS/);
    expect(() => parseSwitchKas('abc')).toThrow(/Amount is in KAS/);
  });

  it('builds a heir DAA from days or an explicit score', () => {
    expect(parseSwitchLockDaa({ mode: 'days', days: '7', tip: 1000 })).toBe(1000 + 7 * DAA_PER_DAY);
    expect(parseSwitchLockDaa({ mode: 'daa', daa: '5000', tip: 1000 })).toBe(5000);
    expect(() => parseSwitchLockDaa({ mode: 'daa', daa: '500', tip: 1000 })).toThrow(/after the live DAA/);
  });

  it('reads the visitor form off the page', () => {
    const root = {
      querySelector(sel) {
        if (sel === '[data-switch-board="1"]') {
          return {
            getAttribute(name) {
              if (name === 'data-pending-act') return 'arm';
              if (name === 'data-wait-mode') return 'days';
              return '';
            },
            querySelector(inner) {
              const values = { '[name="heir"]': 'kaspa:qtest', '[name="stake"]': '5', '[name="days"]': '14', '[name="daa"]': '' };
              return { value: values[inner] || '' };
            },
          };
        }
        return null;
      },
    };
    expect(readSwitchBoard(root)).toEqual({
      act: 'arm',
      heir: 'kaspa:qtest',
      stake: '5',
      days: '14',
      daa: '',
      mode: 'days',
    });
  });
});
