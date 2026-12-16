import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const src = readFileSync(fileURLToPath(new URL('../CreatorEventPage.jsx', import.meta.url)), 'utf8');

describe('event top on a page request', () => {
  it('scrolls up to the event top only, never down on a fresh load', () => {
    const fn = src.slice(src.indexOf('function showEventTop()'), src.indexOf('export default function CreatorEventPage'));
    expect(fn).toContain('if (window.scrollY <= top) return;');
    expect(fn.indexOf('if (window.scrollY <= top) return;')).toBeLessThan(fn.indexOf('window.scrollTo(0, top)'));
  });
});
