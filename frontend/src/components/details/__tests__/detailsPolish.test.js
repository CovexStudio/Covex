import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';

const css = readFileSync(new URL('../detailsPolish.css', import.meta.url), 'utf8');
const cards = readFileSync(new URL('../../../styles/covexDefaultUpgrade.css', import.meta.url), 'utf8');

describe('Details and card polish', () => {
  it('keeps the section links on one row on wider screens', () => {
    expect(css).toMatch(/@media \(min-width: 768px\) \{\s*\.cxd-body \.ed-toc \{\s*flex-wrap: nowrap;/);
  });
  it('gives phone controls 44 px touch areas', () => {
    for (const sel of ['.cvx-id-copy', '.ed-link', 'summary', '.ed-btn']) {
      const line = css.split('\n').find((l) => l.includes(sel));
      expect(line).toContain('min-height: 44PX');
    }
  });
  it('puts the title of a replaced card on its own row on narrow phones', () => {
    expect(cards).toMatch(/@media \(max-width: 399px\) \{[\s\S]*\[data-event-replaced\]\) \.cs-xcard-title \{ flex: 1 0 100%;/);
    expect(cards).toMatch(/\[data-event-replaced\]\) \.cs-xcard-title \{\s*display: block;\s*-webkit-line-clamp: unset;/);
  });
});
