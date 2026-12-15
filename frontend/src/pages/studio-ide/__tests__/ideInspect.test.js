import { describe, it, expect } from 'vitest';
import { upsertRule, declsOf, changed, fromComputed, toHex } from '../ideInspect.js';

const st = { display: 'flex', 'flex-direction': 'row', 'flex-wrap': 'nowrap', gap: '8px', 'padding-top': '4px', 'padding-left': '6px', 'font-size': '16px', 'line-height': '24px', color: 'rgb(255, 255, 255)', 'background-color': 'rgba(0, 0, 0, 0)', 'border-top-width': '0px', 'border-top-style': 'none', 'border-top-color': 'rgb(0, 0, 0)', 'border-radius': '0px', 'box-shadow': 'none', opacity: '1' };

describe('ideInspect', () => {
  it('writes only what changed', () => {
    const b = fromComputed(st);
    expect(declsOf(changed(b, b))).toEqual([]);
    const d = declsOf(changed(b, { ...b, size: '20', gap: '12' }));
    expect(d).toEqual(expect.arrayContaining([['font-size', '20px'], ['gap', '12px']]));
    expect(d.find((x) => x[0] === 'color')).toBeUndefined();
  });
  it('replaces an existing rule and adds a new one', () => {
    const css = 'h1 {\n  color: red;\n}\n';
    const one = upsertRule(css, 'h1', [['color', 'blue']], '');
    expect(one).toMatch(/h1 \{\n  color: blue;\n\}/);
    expect(one).not.toMatch(/red/);
    const two = upsertRule(one, 'h1', [['font-size', '12px']], '(max-width: 720px)');
    expect(two).toMatch(/@media \(max-width: 720px\)/);
    const three = upsertRule(two, 'h1', [['font-size', '14px']], '(max-width: 720px)');
    expect(three.match(/@media/g).length).toBe(1);
    expect(three).toMatch(/14px/);
  });
  it('reads colors', () => {
    expect(toHex('rgb(73, 234, 203)')).toBe('#49eacb');
    expect(toHex('rgba(0, 0, 0, 0)')).toBe('');
  });
});
