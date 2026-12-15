import { describe, it, expect } from 'vitest';
import { listCompiles, rememberCompile, compileLabel } from './compileHistory.js';

const mem = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)) }; };
const res = (hex, name) => ({ success: true, script_hex: hex, contract_name: name });

describe('compile history', () => {
  it('keeps each contract once, newest first', () => {
    const s = mem();
    rememberCompile({ result: res('aa', 'A'), source: 'a' }, s);
    rememberCompile({ result: res('bbbb', 'B'), source: 'b' }, s);
    rememberCompile({ result: res('aa', 'A'), source: 'a2' }, s);
    const l = listCompiles(s);
    expect(l.map((x) => x.name)).toEqual(['A', 'B']);
    expect(l[0].source).toBe('a2');
    expect(compileLabel(l[1], l)).toBe('B, 2 bytes');
  });
  it('ignores failed compiles', () => {
    const s = mem();
    expect(rememberCompile({ result: { success: false } }, s)).toBe(false);
    expect(listCompiles(s)).toEqual([]);
  });
});
