import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// The treasury pricing link was 20px tall. A finger misses a row that short.
// min-h-11 is 44px. The label and destination stay.
const SRC = readFileSync(fileURLToPath(new URL('../Treasury.jsx', import.meta.url)), 'utf8');

describe('treasury pricing link', () => {
  it('keeps View tiers and pricing at a 44px row', () => {
    const start = SRC.indexOf('View tiers and pricing');
    const line = SRC.slice(SRC.lastIndexOf('<Link', start), start);
    expect(start).toBeGreaterThan(-1);
    expect(line).toContain('to="/pricing"');
    expect(line).toContain('inline-flex min-h-11 items-center gap-1.5');
  });
});
