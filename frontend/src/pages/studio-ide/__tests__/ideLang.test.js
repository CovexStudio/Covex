import { describe, it, expect } from 'vitest';
import { isTsSource, shown, stored, outOf, transpile } from '../ideLang.js';

describe('ideLang', () => {
  it('maps TypeScript and JSX names to stored text files and back', () => {
    expect(stored('app.tsx')).toBe('app.tsx.txt');
    expect(stored('style.css')).toBe('style.css');
    expect(shown('app.tsx.txt')).toBe('app.tsx');
    expect(isTsSource('lib/x.ts.txt')).toBe(true);
    expect(isTsSource('notes.txt')).toBe(false);
    expect(outOf('lib/x.ts.txt')).toBe('lib/x.js');
  });
  it('builds TypeScript to plain JavaScript', async () => {
    const js = await transpile('a.ts.txt', 'const n: number = 2; export const twice = (x: number): number => x * n;');
    expect(js).not.toMatch(/: number/);
    expect(js).toMatch(/twice/);
  });
  it('builds JSX with the small DOM helper', async () => {
    const js = await transpile('v.jsx.txt', 'const v = <p className="a">hi</p>;');
    expect(js).toMatch(/h\(['"]p['"]/);
    expect(js).toMatch(/const h=/);
  });
});
