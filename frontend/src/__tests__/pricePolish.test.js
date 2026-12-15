import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(resolve(SRC, rel), 'utf8');

describe('price polish: deposit labels', () => {
  it('StickyActionRail defaults to Deposit', () => {
    expect(read('components/StickyActionRail.jsx')).toMatch(/primaryLabel = 'Deposit'/);
  });
  it('Pools field labels and payout copy say deposit', () => {
    const src = read('pages/Pools.jsx');
    expect(src).not.toMatch(/>(Your |Counter )?[Ss]take</);
    expect(src).not.toMatch(/losing stake|two stakes|same stake/);
    expect(src).toMatch(/>Deposit<input/);
  });
});
