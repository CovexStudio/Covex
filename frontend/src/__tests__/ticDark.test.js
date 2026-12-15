import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(resolve(SRC, rel), 'utf8');

describe('tic tac toe theme is dark', () => {
  it('has no paper colours or light color-scheme', () => {
    const tic = read('sites/siteThemes.css').split('\n').filter((l) => l.includes("tic_match") || /--cs-bg: #0D1017/.test(l));
    const block = read('sites/siteThemes.css').split("[data-theme='tic_match'] {")[1].split('}')[0];
    expect(block).toMatch(/color-scheme: dark/);
    expect(block).toMatch(/--cs-bg: #0D1017/);
    for (const l of tic) expect(l).not.toMatch(/#FBF7EC|#FFFDF6|color-scheme: light/i);
    expect(read('sites/siteExploreCard.css')).not.toMatch(/#FBF7EC/);
  });
});
