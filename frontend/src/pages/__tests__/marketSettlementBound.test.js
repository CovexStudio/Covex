import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = join(dirname(fileURLToPath(import.meta.url)), '../../..');
const read = (path) => readFileSync(join(root, path), 'utf8');
// One bound for every page that explains settlement: the covenant
// settles itself, so Covex never sends a settlement on its own.
const LIMIT = 'never broadcasts a settlement on its own';

describe('settlement bound stays on the explainer pages', () => {
  it('bounds every settlement explanation', () => {
    for (const file of ['src/pages/Whitepaper.jsx', 'src/pages/Readme.jsx', 'src/pages/Terms.jsx']) {
      const text = read(file).replace(/\s+/g, ' ');
      expect(text, file).toContain(LIMIT);
      expect(text, file).not.toContain('pre-authorized settlement');
      expect(text, file).not.toContain('relayer settlement');
    }
    const app = read('src/App.jsx');
    expect(read('src/pages/Readme.jsx')).toContain('never decides an outcome');
    expect(app).toContain('Kaspa enforces each covenant’s spending rules.');
    expect(app).not.toContain('market settlement');
  });

  it('keeps the bound in the current Terms', () => {
    const terms = read('src/pages/Terms.jsx');
    expect(terms).toContain('Version 1.8. Effective 2026-12-10.');
    expect(terms).not.toContain('pre-authorized settlement');
  });
});
