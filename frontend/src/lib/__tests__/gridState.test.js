import { describe, expect, it } from 'vitest';
import { argsFromPicks, cellName, gridDiff, gridFromHex, gridSpec } from '../gridState.js';

describe('grid state', () => {
  it('checks the shape a builder sets', () => {
    expect(gridSpec({ rows: 0, cols: 3 }).ok).toBe(false);
    expect(gridSpec({ rows: 3, cols: 65 }).ok).toBe(false);
    expect(gridSpec({ rows: 3, cols: 3, cellBytes: 3 }).ok).toBe(false);
    const s = gridSpec({ rows: 2, cols: 3, colNames: 'abc' }).spec;
    expect(s.origin).toBe('bottom');
    expect(cellName(s, 1, 2)).toBe('c2');
    expect(cellName(gridSpec({ rows: 2, cols: 3, colNames: 'ab' }).spec, 0, 0)).toBe('1,1');
  });

  it('reads cells little endian, names them, and draws the origin row last', () => {
    const g = gridFromHex('000102030405', { rows: 2, cols: 3, colNames: 'abc', symbols: { 1: 'X', 5: 'O' } });
    expect(g.ok).toBe(true);
    expect(g.cells[1]).toMatchObject({ index: 1, row: 0, col: 1, value: 1, name: 'b1', symbol: 'X', empty: false });
    expect(g.cells[0].empty).toBe(true);
    expect(g.drawRows).toEqual([1, 0]);
    expect(gridFromHex('000102030405', { rows: 2, cols: 3, origin: 'top' }).drawRows).toEqual([0, 1]);
    const wide = gridFromHex('0102', { rows: 1, cols: 1, cellBytes: 2 });
    expect(wide.cells[0].value).toBe(0x0201);
  });

  it('refuses a field of the wrong size or non hex', () => {
    expect(gridFromHex('0001', { rows: 2, cols: 3 }).ok).toBe(false);
    expect(gridFromHex('zz', { rows: 1, cols: 1 }).ok).toBe(false);
  });

  it('reads an 8 by 8 field of 64 bytes', () => {
    const g = gridFromHex('00'.repeat(64), { rows: 8, cols: 8, colNames: 'abcdefgh' });
    expect(g.cells).toHaveLength(64);
    expect(g.cells[12].name).toBe('e2');
  });

  it('diffs two reads and turns picks into entry arguments by the builder rules only', () => {
    const a = gridFromHex('010000', { rows: 1, cols: 3 });
    const b = gridFromHex('000001', { rows: 1, cols: 3 });
    expect(gridDiff(a, b).map((c) => [c.index, c.was, c.value])).toEqual([[0, 1, 0], [2, 0, 1]]);
    const picks = [a.cells[0], a.cells[2]];
    const out = argsFromPicks(picks, { from_x: 'pick0.col', to_x: 'pick1.col', kind: 'pick0.value:map' }, { 1: 7 });
    expect(out).toEqual({ ok: true, args: { from_x: 0, to_x: 2, kind: 7 } });
    expect(argsFromPicks([a.cells[1]], { kind: 'pick0.value:map' }, {}).ok).toBe(false);
    expect(argsFromPicks([], { from_x: 'pick0.col' }).reason).toMatch(/Pick cell 1/);
    expect(argsFromPicks(picks, { x: 'guess' }).ok).toBe(false);
  });
});
