import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// /readme is "How Covex works" (owner t315u copy pass). It explains how an event works once,
// and links out for opcodes (/opcodes), prices (/pricing), risks (/risk) and recovery (/recover).
const SRC = readFileSync(fileURLToPath(new URL('../Readme.jsx', import.meta.url)), 'utf8');

describe('readme path links', () => {
  it('keeps every contents link at a 44px row and the four doors on the page', () => {
    expect(SRC).toContain('inline-flex min-h-11 items-center');
    expect(SRC).toContain('<IntentPaths');
    for (const to of ['to="/opcodes"', 'to="/pricing"', 'to="/risk"', 'to="/recover"', 'to="/sandbox"']) {
      expect(SRC).toContain(to);
    }
    expect(SRC).toContain('Build your own Covenant');
  });

  it('explains the live product, not the old lock catalog', () => {
    expect(SRC).not.toContain("name: 'Conditional outcome'");
    expect(SRC).not.toContain("name: 'Ticket refund'");
    expect(SRC).not.toContain('Refreshing lock stays closed');
    expect(SRC).not.toContain('blocked on mainnet');
    expect(SRC).not.toContain('Nine are pure');
    expect(SRC).not.toContain('Eleven primitives');
    expect(SRC).not.toContain('template');
    expect(SRC).toContain('Refund deadline');
    expect(SRC).toContain('Covex gives the event its address.');
  });
});
