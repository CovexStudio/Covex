import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// The address portfolio activity row used to keep the covenant id on one line
// with truncate, so a phone showed an ellipsis instead of the id the link opens.
const SRC = readFileSync(fileURLToPath(new URL('../AddressPortfolio.jsx', import.meta.url)), 'utf8');

describe('address activity ids', () => {
  it('shows each activity covenant id whole', () => {
    const start = SRC.indexOf('data-testid="address-history-row"');
    const end = SRC.indexOf('export default function AddressPortfolio');
    const block = SRC.slice(start, end);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    expect(block).toContain('{e.covenant_id}');
    expect(block).toContain('break-all');
    expect(block).not.toContain('truncate');
    expect(block).not.toContain('slice(');
  });
});
