import { describe, it, expect } from 'vitest';
import { readTokens, setToken, addToken, colorHex, withColor, lengthOf, kindOf, usesOf, cleanName, cleanValue } from '../ideTokens.js';

const CSS = ':root {\n  --accent: #49eacb; /* mint */\n  --gap: 16px;\n  --font: "Inter", system-ui, sans-serif;\n}\n\n/* --not: red; */\n.card { color: var(--accent); --shade: rgba(0, 0, 0, 0.4); padding: var(--gap); }\n@media (max-width: 600px) {\n  :root { --gap: 8px; }\n}\n';

describe('ideTokens', () => {
  it('reads every custom property with its rule and skips comments', () => {
    const t = readTokens(CSS);
    expect(t.map((x) => x.name)).toEqual(['--accent', '--gap', '--font', '--shade', '--gap']);
    expect(t[0]).toMatchObject({ value: '#49eacb', selector: ':root', media: '', line: 2 });
    expect(t[2].value).toBe('"Inter", system-ui, sans-serif');
    expect(t[3]).toMatchObject({ selector: '.card', value: 'rgba(0, 0, 0, 0.4)' });
    expect(t[4]).toMatchObject({ selector: ':root', media: '@media (max-width: 600px)', value: '8px' });
    for (const x of t) expect(CSS.slice(x.start, x.end)).toBe(x.value);
  });
  it('writes one value in place and leaves the rest of the file as it was', () => {
    const t = readTokens(CSS);
    const out = setToken(CSS, t[1], '24px');
    expect(out).toBe(CSS.replace('--gap: 16px', '--gap: 24px'));
    expect(readTokens(out)[4].value).toBe('8px');
  });
  it('finds the token again when the text moved', () => {
    const t = readTokens(CSS);
    const moved = '/* new line */\n' + CSS;
    expect(setToken(moved, t[0], '#ff0000')).toContain('--accent: #ff0000; /* mint */');
  });
  it('never lets a value break out of its declaration', () => {
    const t = readTokens(CSS);
    const out = setToken(CSS, t[0], 'red; } body { display: none');
    expect(readTokens(out).length).toBe(5);
    expect(out).not.toContain('} body {');
    expect(cleanValue('a;{b}')).toBe('a b');
  });
  it('adds to :root or makes one', () => {
    const out = addToken(CSS, 'radius', '12px');
    expect(readTokens(out).find((x) => x.name === '--radius')).toMatchObject({ selector: ':root', value: '12px' });
    expect(addToken('body { margin: 0; }', '--ink', '#fff')).toBe(':root {\n  --ink: #fff;\n}\n\nbody { margin: 0; }');
    expect(addToken(CSS, '--accent', '#000000')).toContain('--accent: #000000;');
    expect(cleanName('my token!')).toBe('--my-token');
    expect(addToken(CSS, '', 'x')).toBe(CSS);
  });
  it('reads and writes colors', () => {
    expect(colorHex('#abc')).toBe('#aabbcc');
    expect(colorHex('#49EACB80')).toBe('#49eacb');
    expect(colorHex('rgb(255 0 0 / 50%)')).toBe('#ff0000');
    expect(colorHex('hsl(0, 100%, 50%)')).toBe('#ff0000');
    expect(colorHex('white')).toBe('#ffffff');
    expect(colorHex('var(--x)')).toBe('');
    expect(withColor('#49eacb80', '#112233')).toBe('#11223380');
    expect(withColor('rgba(0, 0, 0, 0.4)', '#ff0000')).toBe('rgb(255 0 0 / 0.4)');
    expect(withColor('red', '#00ff00')).toBe('#00ff00');
  });
  it('knows lengths, kinds and uses', () => {
    expect(lengthOf('16px')).toMatchObject({ n: 16, unit: 'px' });
    expect(lengthOf('1.5rem')).toMatchObject({ n: 1.5, unit: 'rem', step: 0.05 });
    expect(lengthOf('calc(1px + 2px)')).toBe(null);
    expect(kindOf('#fff')).toBe('color');
    expect(kindOf('"Inter", serif')).toBe('font');
    expect(kindOf('linear-gradient(red, blue)')).toBe('gradient');
    expect(usesOf({ 'style.css': { text: CSS }, 'app.js': { text: "el.style.setProperty('--accent', x)" } }, '--accent')).toBe(2);
    expect(usesOf({ 'style.css': { text: CSS } }, '--gap')).toBe(1);
  });
});
