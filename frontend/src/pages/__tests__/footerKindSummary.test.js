import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// The footer disclosure was 29px tall on a phone. A finger misses a row that short.
// min-h-11 is 44px. The label and the custom marker stay.
const APP = readFileSync(fileURLToPath(new URL('../../App.jsx', import.meta.url)), 'utf8');
const README = readFileSync(fileURLToPath(new URL('../Readme.jsx', import.meta.url)), 'utf8');

describe('footer kind summary', () => {
  it('keeps the event explainer on How Covex works, not as a stray footer row', () => {
    expect(APP).not.toContain('What each covenant kind actually enforces');
    expect(APP).not.toContain('Browse funded websites, or write one in SilverScript.');
    expect(APP).not.toContain('list-none');
    expect(README).toContain('Details: what the code really does');
    expect(README).toContain('Covex never decides an outcome');
    expect(APP).toContain('Covex never holds your keys and never decides an outcome.');
    expect(APP).not.toContain('market settlement');
    expect(APP).not.toContain('fund and spend on mainnet');
    expect(APP).not.toContain('rejects mainnet developer signing');
    expect(APP).not.toContain('their deploys are refused on the live');
    expect(APP).not.toContain('in the launch build');
  });
});
