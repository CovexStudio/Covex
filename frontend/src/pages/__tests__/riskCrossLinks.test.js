import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const SRC = readFileSync(fileURLToPath(new URL('../Risk.jsx', import.meta.url)), 'utf8');
const ROW = 'className="inline-flex min-h-11 items-center text-kaspa-green light:text-teal-600 hover:underline"';

describe('risk cross links', () => {
  it('keeps the terms and privacy links at a 44px row', () => {
    expect(SRC.split('className="text-kaspa-green light:text-teal-600 hover:underline"').length - 1).toBe(0);
    expect(SRC.split(ROW).length - 1).toBe(2);
    expect(SRC).toContain('to="/terms"');
    expect(SRC).toContain('to="/privacy"');
  });
});
