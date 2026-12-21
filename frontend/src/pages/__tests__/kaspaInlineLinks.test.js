import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// The history citations were 14px and 20px. min-h-11 makes each row 44px.
const SRC = readFileSync(fileURLToPath(new URL('../WhatIsKaspa.jsx', import.meta.url)), 'utf8');
const ROW = 'className="inline-flex min-h-11 items-center text-[#49EACB] hover:underline"';

function after(needle) {
  const at = SRC.indexOf(needle);
  return SRC.slice(at, at + 420);
}

function before(needle) {
  const at = SRC.indexOf(needle);
  return SRC.slice(Math.max(0, at - 320), at);
}

describe('Kaspa inline history links', () => {
  it('keeps source citations at a 44px row', () => {
    expect(SRC.split('className="text-[#49EACB] hover:underline"').length - 1).toBe(0);
    expect(after('account of that history')).toContain(ROW);
    expect(after('confirmation sentence follows')).toContain(ROW);
    expect(SRC).not.toContain('kaspaexplained.com');
    expect(SRC).not.toContain('kaspalytics');
    expect(SRC).not.toContain('cointribune');
    expect(SRC).not.toContain('kas-smiths');
    expect(SRC).toContain("href: explorerBase('mainnet')");
    expect(SRC).not.toContain('medium.com');
    expect(SRC).not.toContain('discord.gg');
    const chips = SRC.match(/className="inline-flex min-h-11 items-center gap-1\.5 px-3 py-1 rounded-full[^"]*"/g) || [];
    expect(chips).toHaveLength(3);
  });
});
