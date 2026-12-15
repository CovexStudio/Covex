// CC-POLISH-TICTACTOE (grokbot2): coins below the 1 KAS minimum are not counted or listed as open
// tables, the desktop column is full width, and hero buttons keep their label on one line.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { ticBelowMinimum } from '../siteKinds.js';

const SRC = (p) => readFileSync(resolve(__dirname, '..', p), 'utf8');

describe('tic tac toe polish', () => {
  it('a 0.2 KAS coin is below the minimum, a 1 KAS coin is not', () => {
    expect(ticBelowMinimum('tic_match', { state: { amount: 20 } })).toBe(true);
    expect(ticBelowMinimum('tic_match', { state: { amount: 100 } })).toBe(false);
  });
  it('the lobby keeps stuck coins out of Waiting and the start panel count', () => {
    const site = SRC('CovenantSite.jsx');
    expect(site).toMatch(/open\.filter\(\(r\) => !ticBelowMinimum\(kind, r\)\)/);
    expect(site).toMatch(/Below the 1 KAS minimum, cannot be joined/);
    expect(site).toMatch(/\(game\?\.waiting \|\| \[\]\)\.filter\(\(r\) => !ticBelowMinimum\(kind, r\)\)\.length/);
  });
  it('full width at desktop and one line hero buttons', () => {
    const css = SRC('eventLayout.css');
    expect(css).toMatch(/\[data-site-kind='tic_match'\] \.cs-body,?\s[^{]*\{ max-width: 1240px; \}/);
    expect(css).toMatch(/\.cs-hero-cta \.cs-btn \{ white-space: nowrap;/);
  });
});
