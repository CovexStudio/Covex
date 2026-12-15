import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// The studio event link was 16px tall once a table was open. A finger misses a row that short.
// min-h-11 is 44px. The label and covenant destination stay.
const SRC = readFileSync(fileURLToPath(new URL('../../components/ChessHall.jsx', import.meta.url)), 'utf8');

describe('chess studio event link', () => {
  it('keeps the covenant page at a 44px row', () => {
    const start = SRC.indexOf('Covenant page');
    const line = SRC.slice(SRC.lastIndexOf('<Link', start), start);
    expect(start).toBeGreaterThan(-1);
    expect(line).toContain('to={`/covenant/${encodeURIComponent(match.deployTx || \'\')}`}');
    expect(line).toContain('flex min-h-11 w-full items-center justify-center');
  });
});
