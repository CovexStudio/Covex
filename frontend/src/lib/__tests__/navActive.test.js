// every top nav item lights green on its own pages, on direct load, click, back and
// forward (all read the same pathname), and on sub routes. There is no Claim item:
// /claim redirects to Build's claim section and lights Build while it does.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { navSection } from '../navActive.js';

const CASES = [
  ['/', 'explore'], ['/explore', 'explore'], ['/studio/c/chess', 'explore'], ['/studio/c/chess/ab12', 'explore'],
  [`/studio/c/${'a'.repeat(64)}`, 'explore'], [`/studio/c/${'a'.repeat(64)}/${'b'.repeat(64)}`, 'explore'], ['/c/raffle', 'explore'],
  [`/studio/s/${'c'.repeat(64)}`, 'explore'], ['/covenant/abc', 'explore'], ['/address/kaspa:qq', 'explore'],
  ['/claim', 'build'], ['/claim/', 'build'],
  ['/sandbox', 'build'], ['/build', 'build'], ['/studio', 'studio'], ['/studio/publish', 'studio'], ['/studio/games', 'studio'], ['/covenant/abc/studio', 'studio'],
  ['/pricing', 'pricing'], ['/premium', 'pricing'],
  ['/learn', ''], ['/terms', ''], ['/claimed', ''],
];

describe('nav active state per route', () => {
  it.each(CASES)('%s lights %s', (p, want) => {
    expect(navSection(p)).toBe(want);
  });

  it('desktop and mobile links all read the same table', () => {
    const app = readFileSync(path.resolve(__dirname, '../../App.jsx'), 'utf8');
    for (const [to, key] of [['/explore', 'explore'], ['/build', 'build'], ['/studio', 'studio'], ['/pricing', 'pricing']]) {
      const desk = new RegExp(`<NavLink to="${to}"[^>]*className=\\{\\(\\) => NL\\(\\{ isActive: navSec === '${key}' \\}\\)\\}`);
      const mob = new RegExp(`<NavLink to="${to}"[^>]*className=\\{\\(\\) => NL_MOBILE\\(\\{ isActive: navSec === '${key}' \\}\\)\\}`);
      expect(app).toMatch(desk);
      expect(app).toMatch(mob);
    }
  });

  it('has no Claim item, and /claim only redirects to Build\'s claim section', () => {
    const app = readFileSync(path.resolve(__dirname, '../../App.jsx'), 'utf8');
    expect(app).not.toMatch(/<NavLink to="\/claim"/);
    expect(app).not.toMatch(/navSec === 'claim'/);
    expect(app).not.toMatch(/<StudioPublish start=/);
    expect(app).toMatch(/<Route path="\/claim" element=\{<ClaimToBuild \/>\} \/>/);
    expect(navSection('/claim')).not.toBe('claim');
  });
});
