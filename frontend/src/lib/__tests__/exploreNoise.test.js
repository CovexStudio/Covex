import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { isExploreNoise, isTestDescription, isTestTitle } from '../exploreNoise.js';

const EXPLORER = readFileSync(fileURLToPath(new URL('../../pages/Explorer.jsx', import.meta.url)), 'utf8');

describe('Explore noise filter (owner 2026-11-23)', () => {
  it('drops auto-named covenants that have no published page', () => {
    expect(isExploreNoise({ name: 'P2sh Silverscript', hasPage: false })).toBe(true);
    expect(isExploreNoise({ name: 'p2sh-silverscript', hasPage: false })).toBe(true);
    expect(isExploreNoise({ name: 'Covenant', hasPage: false })).toBe(true);
    expect(isExploreNoise({ name: '', hasPage: false })).toBe(true);
  });

  it('drops test and debug pages even when they have a page', () => {
    expect(isTestTitle('Test')).toBe(true);
    expect(isTestTitle('test covenant 2')).toBe(true);
    expect(isTestTitle('Debug')).toBe(true);
    expect(isExploreNoise({ name: 'Test', hasPage: true })).toBe(true);
    expect(isTestDescription("It's just a Test Covenant")).toBe(true);
    expect(isExploreNoise({ name: 'Anything', hasPage: true, description: "It's just a Test Covenant" })).toBe(true);
  });

  it('keeps named live sites and real community covenants', () => {
    for (const name of ['Keepsake', 'Block score capsule', 'Age capsule', 'Secret drop', 'Chess 10 min', 'KAS price on Jan 1, 2027', 'Testament vault']) {
      expect(isExploreNoise({ name, hasPage: true })).toBe(false);
      expect(isExploreNoise({ name, hasPage: false })).toBe(false);
    }
    expect(isExploreNoise({ name: 'Keepsake', hasPage: true, description: 'One coin, held under a single key.' })).toBe(false);
    expect(isExploreNoise({ name: 'P2sh Silverscript', hasPage: true })).toBe(false);
  });

  it('is wired into every Explore list and the filter row has no count', () => {
    expect(EXPLORER).toContain("from '../lib/exploreNoise.js'");
    expect(EXPLORER).toMatch(/survivingCovenants = \(includeRaw[^;]*\)\.filter\(notExploreNoise\)/s);
    expect(EXPLORER).toContain('isExploreNoise({ name, hasPage: true');
    expect(EXPLORER).not.toContain('exactCount(interactiveShown)');
    expect(EXPLORER).not.toMatch(/live website\$\{/);
  });
});
