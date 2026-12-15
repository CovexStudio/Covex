import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// Closed market history was a 20px summary. min-h-11 makes the row 44px.
// The native disclosure marker stays, so the summary is not turned into flex.
const SRC = readFileSync(fileURLToPath(new URL('../Markets.jsx', import.meta.url)), 'utf8');

describe('closed market history', () => {
  it('keeps the disclosure at a 44px row', () => {
    const start = SRC.indexOf('Closed market history');
    const line = SRC.slice(SRC.lastIndexOf('<summary', start), start);
    expect(start).toBeGreaterThan(-1);
    expect(line).toContain('cursor-pointer min-h-11 text-sm font-semibold text-gray-200');
    expect(line).not.toContain('list-none');
    expect(line).not.toContain('flex');
    expect(SRC).toContain('Settlement is not offered from this page.');
  });
});
