import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// The Atlas disclosures were a 16px text line. A finger misses Evidence and the
// source list. min-h-11 is 44px. The labels stay.
const SRC = readFileSync(fileURLToPath(new URL('../Atlas.jsx', import.meta.url)), 'utf8');

describe('atlas disclosures', () => {
  it('gives Evidence and the source list a 44px row', () => {
    const rows = SRC.match(/<summary className="min-h-11 py-3\.5 text-xs[^"]*">/g) || [];
    expect(rows).toHaveLength(2);
    expect(SRC).toContain('The {meta.sources.length} sources it is generated from');
    const evidence = SRC.indexOf('Evidence');
    const summary = SRC.lastIndexOf('<summary', evidence);
    expect(SRC.slice(summary, evidence)).toContain('min-h-11 py-3.5');
  });
});
