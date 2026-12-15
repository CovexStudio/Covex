import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const SRC = readFileSync(fileURLToPath(new URL('../Terms.jsx', import.meta.url)), 'utf8');
const ROW = 'className="inline-flex min-h-11 items-center text-kaspa-green light:text-teal-600 hover:underline"';

describe('terms cross links', () => {
  it('keeps the in-page cross links at a 44px row', () => {
    expect(SRC.split(ROW).length - 1).toBe(5);
    expect(SRC.split('className="text-kaspa-green light:text-teal-600 hover:underline"').length - 1).toBe(0);
    expect(SRC).toContain('to="/privacy"');
    expect(SRC).toContain('to="/risk"');
    expect(SRC).toContain('mailto:${EMAIL}');
  });
});
