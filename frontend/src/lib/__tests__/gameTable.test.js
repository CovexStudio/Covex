import { describe, expect, it } from 'vitest';
import { gamesOfTable, joinMatches, openingAmount, openingFitsTable, tableClockText, tableSpec } from '../gameTable.js';

const BANNED = /\b(bet|wager|odds|jackpot|gamble|casino|lottery|pot|gate|winner takes|open a prediction)\b|[\u2013\u2014]/i;
const T10 = 'aa'.repeat(32);
const T30 = 'bb'.repeat(32);

describe('reusable tables', () => {
  it('stores a table by template hash with fixed values', () => {
    expect(tableSpec({ templateHash: 'zz' }).ok).toBe(false);
    expect(tableSpec({ templateHash: T10, fixed: { 'bad-name': 1 } }).ok).toBe(false);
    expect(tableSpec({ templateHash: T10, fixed: { clock_initial: 1.5 } }).ok).toBe(false);
    const ten = tableSpec({ templateHash: T10.toUpperCase(), fixed: { clock_initial: 6000 } }).table;
    const thirty = tableSpec({ templateHash: T30, fixed: { clock_initial: 18000 } }).table;
    expect(ten.templateHash).toBe(T10);
    expect(tableClockText(ten)).toBe('10:00');
    expect(tableClockText(thirty)).toBe('30:00');
    expect(tableClockText(tableSpec({ templateHash: T10 }).table)).toBe('');
  });

  it('lets the opener pick any amount and warns, never caps', () => {
    expect(openingAmount('0').ok).toBe(false);
    expect(openingAmount('abc').ok).toBe(false);
    const small = openingAmount('1000');
    expect(small.ok).toBe(true);
    expect(small.warnings).toHaveLength(1);
    expect(small.warnings[0]).not.toMatch(BANNED);
    expect(openingAmount('1000000000000000').warnings).toEqual([]);
  });

  it('a join must equal the opening amount', () => {
    expect(joinMatches(100000000n, 100000000n)).toBe(true);
    expect(joinMatches('100000000', '99999999')).toBe(false);
    expect(joinMatches(0, 0)).toBe(false);
    expect(joinMatches('x', 1)).toBe(false);
  });

  it('a game must use the clock its table fixes', () => {
    const ten = tableSpec({ templateHash: T10, fixed: { clock_initial: 6000 } }).table;
    expect(openingFitsTable(ten, { clock_initial: 6000, deposit: 5 }).ok).toBe(true);
    const wrong = openingFitsTable(ten, { clock_initial: 18000 });
    expect(wrong.ok).toBe(false);
    expect(wrong.reason).not.toMatch(BANNED);
  });

  it('lists each game under its own table, newest first', () => {
    const ten = tableSpec({ templateHash: T10 }).table;
    const rows = [
      { covenantId: '01'.repeat(32), templateHash: T10, status: 'waiting', openedDaa: 5 },
      { covenantId: '02'.repeat(32), templateHash: T10, status: 'waiting', openedDaa: 9 },
      { covenantId: '03'.repeat(32), templateHash: T30, status: 'live', openedDaa: 7 },
      { covenantId: '04'.repeat(32), templateHash: T10, status: 'ended', openedDaa: 1 },
      { covenantId: 'nothex', templateHash: T10, status: 'live', openedDaa: 1 },
    ];
    const g = gamesOfTable(ten, rows);
    expect(g.waiting.map((r) => r.openedDaa)).toEqual([9, 5]);
    expect(g.live).toEqual([]);
    expect(g.ended).toHaveLength(1);
  });
});
