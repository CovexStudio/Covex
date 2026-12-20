import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// Back to Explorer on an address page was 20px tall. A finger misses a row that short.
// min-h-11 is 44px. The label and destination stay.
const SRC = readFileSync(fileURLToPath(new URL('../AddressPortfolio.jsx', import.meta.url)), 'utf8');

describe('address back link', () => {
  it('keeps Back to Explorer at a 44px row', () => {
    // The back control is an icon only (owner 13:29); the label lives in aria-label.
    const start = SRC.indexOf('aria-label="Back to Explorer"');
    const line = SRC.slice(SRC.lastIndexOf('<Link', start), SRC.indexOf('</Link>', start));
    expect(start).toBeGreaterThan(-1);
    expect(line).toContain('to="/explore"');
    expect(line).toContain('inline-flex min-h-11 min-w-11 items-center');
    expect(line).toContain('<ArrowLeft');
    expect(line).not.toMatch(/\/>\s*Back to Explorer/);
  });
});
