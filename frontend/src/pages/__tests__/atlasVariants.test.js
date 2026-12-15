import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// The builder table is wider than a phone. Kind id, decompile, and enforcement
// reality sat past the right edge behind a thin scrollbar.
const SRC = readFileSync(fileURLToPath(new URL('../Atlas.jsx', import.meta.url)), 'utf8');

describe('builder variant rows', () => {
  it('stacks every field on a phone and keeps the table from md up', () => {
    const start = SRC.indexOf('aria-label="Builder variants"');
    const end = SRC.indexOf('Every builder variant the backend can emit');
    const block = SRC.slice(start, end);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    expect(block).toContain('md:hidden');
    expect(block).toContain('kind id format');
    expect(block).toContain('enforcement reality');
    expect(block).toContain('break-all');
    expect(block).toContain('hidden md:block');
    expect(block).not.toContain('truncate');
  });
});
