import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// The three source chips under the Kaspa primer lede were 26px tall on a phone.
// A finger target that short misses the link. min-h-11 is 44px.
const SRC = readFileSync(fileURLToPath(new URL('../WhatIsKaspa.jsx', import.meta.url)), 'utf8');

describe('Kaspa source chips', () => {
  it('keeps the three links at a 44px row', () => {
    const start = SRC.indexOf('https://kaspa.org/lore');
    const end = SRC.indexOf('Parallel blocks and the GHOSTDAG selected chain');
    const block = SRC.slice(start, end);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const chips = block.match(/className="inline-flex min-h-11 items-center gap-1\.5 px-3 py-1 rounded-full[^"]*"/g) || [];
    expect(chips).toHaveLength(3);
    expect(block).toContain('kaspa.org/lore');
    expect(block).toContain('Toccata guide');
    expect(block).toContain('rusty-kaspa');
    expect(block).toContain('https://docs.kaspa.org/toccata');
    expect(block).toContain('https://github.com/kaspanet/rusty-kaspa');
  });

  it('the primer lede names Kaspa, not mainnet', () => {
    expect(SRC).toContain('Kaspa has run at 10 blocks per second since Crescendo on 5 May 2025.');
    expect(SRC).not.toContain('Mainnet has run at 10 blocks per second');
    expect(SRC).toContain('Kaspa launched on 7 November 2021');
    expect(SRC).toContain('Kaspa opened on 7 November 2021');
    expect(SRC).not.toContain('Mainnet opened on 7 November 2021');
    expect(SRC).toContain('Consensus on Kaspa is still GHOSTDAG.');
  });
});

describe('Kaspa primer source rows', () => {
  it('keeps the six later source links at a 44px row', () => {
    const live = SRC.indexOf('What is live, and what is next');
    const mining = SRC.indexOf('kHeavyHash and mining');
    const silver = SRC.indexOf('SilverScript and covenants');
    const library = SRC.indexOf('Papers');
    const status = SRC.slice(live, mining);
    const tools = SRC.slice(silver, library);
    expect(live).toBeGreaterThan(-1);
    expect(mining).toBeGreaterThan(live);
    expect(library).toBeGreaterThan(silver);
    for (const block of [status, tools]) {
      expect(block).toContain('inline-flex min-h-11 items-center text-[#49EACB] hover:underline');
      expect(block).not.toContain('className="text-[#49EACB] hover:underline"');
    }
    for (const name of [
      'DAGKnight paper',
      'Programmability guide',
      'SilverScript compiler',
      'KIP-17 covenant script',
      'Covenants guide',
    ]) {
      expect(SRC.slice(live, library)).toContain(name);
    }
  });
});
