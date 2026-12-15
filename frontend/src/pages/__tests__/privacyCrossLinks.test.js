import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const SRC = readFileSync(fileURLToPath(new URL('../Privacy.jsx', import.meta.url)), 'utf8');
const ROW = 'className="inline-flex min-h-11 items-center text-kaspa-green light:text-teal-600 hover:underline"';

describe('privacy cross links', () => {
  it('keeps the closing cross links and mail rows at a 44px row', () => {
    expect(SRC.split('className="text-kaspa-green light:text-teal-600 hover:underline"').length - 1).toBe(0);
    expect(SRC.split(ROW).length - 1).toBe(4);
    expect(SRC).toContain('to="/terms"');
    expect(SRC).toContain('to="/risk"');
    expect(SRC).toContain('mailto:${EMAIL}');
  });
});
