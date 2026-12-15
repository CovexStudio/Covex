import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// View on explorer on an address page was 17px tall. A finger misses a row that short.
// min-h-11 is 44px. The label, the explorer host, and the new-tab target stay.
const SRC = readFileSync(fileURLToPath(new URL('../AddressPortfolio.jsx', import.meta.url)), 'utf8');

describe('address explorer link', () => {
  it('keeps View on explorer at a 44px row', () => {
    const start = SRC.indexOf('View on explorer');
    const line = SRC.slice(SRC.lastIndexOf('<a', start), start);
    expect(start).toBeGreaterThan(-1);
    expect(line).toContain('explorerAddressUrl(addr, network)');
    expect(line).toContain('target="_blank"');
    expect(line).toContain('inline-flex min-h-11 items-center gap-1 text-[11px]');
  });
});
