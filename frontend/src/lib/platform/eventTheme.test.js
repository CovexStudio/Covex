import { describe, it, expect } from 'vitest';
import { parseColor, readTheme, themeVars, layoutOf, contrast, DEFAULT_THEME } from './eventTheme.js';

describe('event theme', () => {
  it('reads the meta form the spec gives', () => {
    const r = readTheme('bg=#100d0a; surface=#1b1611; text=#f1e8d6; muted=#ac9f87; accent=#d4ad62; line=rgba(236,220,186,.14); font=serif; radius=14');
    expect(r.fellBack).toBe(false);
    expect(r.theme).toMatchObject({ bg: '#100d0a', accent: '#d4ad62', line: 'rgba(236,220,186,0.14)', font: 'serif', radius: 14 });
  });
  it('falls back when text on bg is under 4.5:1', () => {
    const r = readTheme('bg=#777777; text=#888888');
    expect(r.fellBack).toBe(true);
    expect(r.theme).toEqual({ ...DEFAULT_THEME });
  });
  it('drops bad values and names them', () => {
    const r = readTheme({ bg: '#000', text: '#fff', accent: 'red; x', font: 'comic', radius: 99 });
    expect(r.theme.accent).toBe(DEFAULT_THEME.accent);
    expect(r.problems).toEqual(['accent is not a colour', 'font is sans, serif or mono', 'radius is 0 to 28']);
  });
  it('parses colours and contrast', () => {
    expect(parseColor('rgb(0 0 0 / 50%)')).toMatchObject({ a: 0.5 });
    expect(parseColor('url(x)')).toBeNull();
    expect(Math.round(contrast(parseColor('#000'), parseColor('#fff')))).toBe(21);
  });
  it('gives CSS vars and the layout', () => {
    expect(themeVars({ font: 'mono' })['--ev-font']).toMatch(/monospace/);
    expect(layoutOf(' Integrated ')).toBe('integrated');
    expect(layoutOf('x')).toBe('plain');
  });
});
