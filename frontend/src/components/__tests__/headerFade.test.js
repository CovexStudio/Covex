import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// The header met the DAG on a 1px inset line. The fade lives on ::before so the
// logo and the open mobile drawer are not masked with it.
const CSS = readFileSync(fileURLToPath(new URL('../../index.css', import.meta.url)), 'utf8');
const start = CSS.indexOf('nav.site-header {');
const end = CSS.indexOf('/* Section kicker:');
const BLOCK = CSS.slice(start, end);

describe('header DAG fade', () => {
  it('is a 64px blur bar with no fade mask', () => {
    expect(BLOCK).not.toContain('inset 0 -1px');
    expect(BLOCK).toContain('height: 64px');
    expect(BLOCK).toContain('background: rgba(10, 14, 18, 0.38)');
    expect(BLOCK).toContain('backdrop-filter: blur(22px) saturate(1.2)');
    expect(BLOCK).not.toContain('backdrop-filter: blur(12px)');
    expect(BLOCK).not.toContain('backdrop-filter: blur(36px)');
    expect(BLOCK).not.toContain('rgba(8, 10, 14, 0.34)');
    expect(BLOCK).not.toContain('background: #12161e');
    expect(BLOCK).not.toContain('backdrop-filter: none');
    expect(BLOCK).not.toContain('rgba(10, 14, 18, 0.42)');
    expect(BLOCK).not.toContain('mask-image:');
    expect(BLOCK).not.toContain('height: 84px');
    expect(BLOCK).not.toContain('height: 120px');
    expect(BLOCK).toContain('nav.site-header:has(#mobile-nav-drawer)::before');
    expect(BLOCK).toContain('box-shadow: none');
    expect(BLOCK).not.toContain('border-bottom: 1px solid rgba(73, 234, 203, 0.16)');
    expect(BLOCK).toContain('border: 0');
  });
});
