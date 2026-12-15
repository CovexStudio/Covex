// CC-POLISH-RAFFLE (grokbot2): plain kicker, the draw time as DAA score plus UTC in one sentence,
// solid countdown tiles.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const SRC = (p) => readFileSync(resolve(__dirname, '..', p), 'utf8');

describe('raffle polish', () => {
  it('reads as plain words', () => {
    const s = SRC('RaffleSite.jsx');
    expect(s).toMatch(/one ticket wins the whole prize/);
    expect(s).not.toMatch(/paid everything/);
    expect(s).toMatch(/\{draw\.utc \? `, \$\{draw\.utc\}` : ''\}/);
  });
  it('countdown tiles are solid dark and summary labels stay on one line', () => {
    const css = SRC('raffle.css');
    expect(css).toMatch(/\.rf-cd-cell \{ background: #0b0c16;/);
    expect(css).toMatch(/\.rf-sum dt \{ white-space: nowrap; \}/);
  });
});
