import { addressHint } from '../../lib/addressHint.js';
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const SRC = readFileSync(fileURLToPath(new URL('../AddressPortfolio.jsx', import.meta.url)), 'utf8');

describe('address portfolio copy', () => {
  it('keeps a short empty state and drops the old header clutter', () => {
    expect(SRC).toContain('No covenants yet.');
    expect(SRC).toContain('Build a covenant');
    expect(SRC).toContain('View on explorer');
    expect(SRC).toContain('>{addressHint(addr)}</summary>');
    expect(SRC).toContain('Full portfolio address ending in');
    expect(SRC).toContain('<code>{addr}</code>');
    expect(SRC).toContain('CopyButton value={addr} label="Copy address"');
    expect(SRC).toContain('dir="ltr">{c.tx_id}</code>');
    expect(SRC).not.toContain('truncateMiddle');
    expect(SRC).not.toContain('Address portfolio');
    expect(SRC).not.toMatch(/Address <span className="text-kaspa-green/);
    expect(SRC).not.toContain('No paid tier on this address.');
    expect(SRC).not.toContain('No covenants deployed from this address yet.');
    expect(SRC).not.toContain('Start with a hashlock');
    expect(SRC).not.toContain('Covenants appear here as soon as the indexer discovers them.');
  });

  it('only renders a name or tier when one is present', () => {
    expect(SRC).toContain('presentNamesView(names)');
    expect(SRC).toContain('TIER_STATE_ACTIVE');
    expect(SRC).toMatch(/tier\.state !== TIER_STATE_ACTIVE/);
  });
});

it('identifies both ends without mutating short identifiers', () => {
  for (const prefix of ['kaspa', 'kaspatest', 'kaspasim']) {
    const address = prefix + ':q26fa' + 'p'.repeat(45) + 'h72ds9fq';
    expect(addressHint(address)).toBe(prefix + ':q26fa\u2002h72ds9fq');
  }
  expect(addressHint('kaspa:short')).toBe('kaspa:short');
});
