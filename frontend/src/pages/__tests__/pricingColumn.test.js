import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// A max-w-3xl title inside the wide pricing board used to match the reading
// column and paint a 48rem black stripe through the card gap.
const CSS = readFileSync(new URL('../../covex-instrument.css', import.meta.url), 'utf8');

describe('pricing board is not a reading column', () => {
  it('clears the black stripe on the pricing board', () => {
    expect(CSS).toContain('html.dark main > :has(.pricing-board)');
    const rule = CSS.slice(CSS.indexOf('html.dark main > :has(.pricing-board)'));
    expect(rule.startsWith('html.dark main > :has(.pricing-board) {')).toBe(true);
    expect(rule.slice(0, 220)).toContain('background: transparent !important');
    expect(rule.slice(0, 220)).toContain('background-image: none !important');
  });

  it('does not paint a reading column behind text pages (t76u)', () => {
    expect(CSS).not.toContain('background: linear-gradient(#000, #000) center / min(48rem, 100%) 100% no-repeat');
    expect(CSS).not.toContain('linear-gradient(to right, rgba(0, 0, 0, 0), #000 3rem');
    expect(CSS).toContain('t76u: no box behind body copy');
  });
});
