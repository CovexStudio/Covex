import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const SRC = readFileSync(fileURLToPath(new URL('../Treasury.jsx', import.meta.url)), 'utf8');

describe('ranking formula', () => {
  it('lists MAX, PRO, BUILDER and everyone else, without a wrapping formula block', () => {
    const start = SRC.indexOf('Explore ranking');
    const end = SRC.indexOf('Recent tier payments');
    const block = SRC.slice(start, end);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    expect(block).toContain('data-rank="max"');
    expect(block).toContain('data-rank="pro"');
    expect(block).toContain('data-rank="builder"');
    expect(block).toContain('data-rank="rest"');
    expect(block).toContain('PRO stays above BUILDER');
    expect(block).toContain('BUILDER stays above everyone else');
    expect(block).not.toContain('<pre');
    expect(block).not.toContain('rank = tier');
    expect(block).not.toContain('including BUILDER');
    expect(block).not.toContain('cx-empty-dot');
  });
});
