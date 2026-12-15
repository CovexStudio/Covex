import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const provider = readFileSync(fileURLToPath(new URL('../ThemeProvider.jsx', import.meta.url)), 'utf8');
const css = readFileSync(fileURLToPath(new URL('../../index.css', import.meta.url)), 'utf8');
const html = readFileSync(fileURLToPath(new URL('../../../index.html', import.meta.url)), 'utf8');
const dag = readFileSync(fileURLToPath(new URL('../DagBackground.jsx', import.meta.url)), 'utf8');

describe('dark-only lock', () => {
  it('first paint removes html.light before adding dark', () => {
    expect(html).toContain("d.classList.remove('light')");
    expect(html).toContain("d.classList.add('dark')");
    expect(html).toContain("d.setAttribute('data-theme','dark')");
  });

  it('ThemeProvider strips light and watches for it coming back', () => {
    expect(provider).toContain("root.classList.remove('light')");
    expect(provider).toContain('MutationObserver');
    expect(provider).toContain("localStorage.setItem('covex-theme', 'dark')");
    expect(provider).not.toMatch(/classList\.add\('light'\)/);
  });

  it('light: utilities cannot match html.light', () => {
    expect(css).toMatch(/@custom-variant light \(&:where\(\.covex-light-never/);
    expect(css.split('\n').some((line) => line.startsWith('@custom-variant light (&:where(.light,'))).toBe(false);
  });

  it('the DAG backdrop always uses the dark frame', () => {
    expect(dag).toContain("const theme = 'dark'");
    expect(dag).toContain("light: '/dag/?theme=light'");
  });
});
