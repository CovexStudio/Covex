// ONE covenant count, top and bottom. Owner directive 2026-08-16: "make it the same at the top
// and bottom."
//
// HISTORY, so the next iteration does not walk the same circle. The hero card shows the public
// third-party index's network-wide total; the footer used to show Covex's OWN indexed count.
// First those two numbers sat on one page unlabelled (read as a contradiction, owner reported
// it), then they were labelled apart ("indexed by Covex" vs the network total) - and the owner
// rejected that too: two covenant counts on one page read as a bug no matter how they are
// captioned. The resolution is that the footer reads the SAME field the hero reads
// (external_crosscheck, the third-party network-wide count) and renders it through the SAME
// banded formatter, so the two surfaces cannot disagree in value or in style. When the
// crosscheck has no fresh reading, the hero shows N/A and the footer omits the count entirely -
// it never falls back to a DIFFERENT number.
//
// Source-text assertions, because the failure mode is a well-meaning edit reintroducing a second
// source or a second formatter, not a component misbehaving at runtime.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const APP = readFileSync(fileURLToPath(new URL('../App.jsx', import.meta.url)), 'utf8');
const EXPLORER = readFileSync(fileURLToPath(new URL('../pages/Explorer.jsx', import.meta.url)), 'utf8');

describe('the footer does not print a third covenant count', () => {
  it('keeps the hero on holding_count and holding_sompi', () => {
    expect(EXPLORER).toContain('holding_count');
    expect(EXPLORER).toContain('holding_sompi');
    // covexbot v4 (owner rule: no totals): the hero figures are gone.
    expect(EXPLORER.slice(EXPLORER.indexOf('covex-first-screen relative'), EXPLORER.indexOf('id="explorer-results"'))).not.toContain('Locked now');
    expect(EXPLORER).not.toContain('<HeroStats');
    expect(EXPLORER).not.toMatch(/third-party index \(display only\)/);
  });

  it('does not reprint indexed_count in the footer', () => {
    expect(APP).not.toMatch(/d\.indexed_count \?\? d\.indexed_covenants \?\? d\.active_covenants/);
    expect(APP).not.toMatch(/state\.totalStr/);
    expect(APP).not.toMatch(/their_covenants/);
    expect(APP).not.toMatch(/formatCountBanded/);
    expect(EXPLORER).not.toMatch(/formatCountBanded/);
  });

  it('does not print a mainnet chip in the footer', () => {
    expect(APP).not.toContain('<LiveStatus />');
    expect(APP).not.toMatch(/list && typeof list\.total === 'number'/);
  });
});
