import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// The page head is the title. These four pages do not open with a control
// back to Explore.
const root = fileURLToPath(new URL('..', import.meta.url));

describe('explorer back link', () => {
  it('does not put an Explore control at the top of these pages', () => {
    const files = ['Atlas.jsx', 'Terms.jsx', 'Risk.jsx', 'Privacy.jsx'];
    for (const name of files) {
      const src = readFileSync(`${root}/${name}`, 'utf8');
      expect(src, name).toContain('h-display');
      expect(src, name).not.toMatch(/to="\/"/);
      expect(src, name).not.toMatch(/>\s*Explorer\s*</);
    }
  });
});
