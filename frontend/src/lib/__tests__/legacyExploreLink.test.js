import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { isLegacyExploreLink } from '../scrollToHash.js';

const read = (rel) => readFileSync(new URL(rel, import.meta.url), 'utf8');

describe('old /#explorer-results links open Explore at the top', () => {
  it('matches only the home page results fragment', () => {
    expect(isLegacyExploreLink('/', '#explorer-results')).toBe(true);
    expect(isLegacyExploreLink('', '#explorer-results')).toBe(true);
    expect(isLegacyExploreLink('/', '')).toBe(false);
    expect(isLegacyExploreLink('/about', '#explorer-results')).toBe(false);
    expect(isLegacyExploreLink('/', '#indexed')).toBe(false);
  });
  it('RouteMeta sends them to /explore with replace and skips the hash scroll', () => {
    const src = read('../../components/RouteMeta.jsx');
    expect(src).toContain("navigate('/explore', { replace: true })");
    expect(src).toContain('legacyExplore ? undefined : followHash(hash)');
  });
  it('the home arrow no longer writes the fragment into the URL', () => {
    expect(read('../../pages/Explorer.jsx')).not.toContain("replaceState(null, '', '#explorer-results')");
  });
  it('Studio site links point at /explore', () => {
    expect(read('../puckCatalogExtra.jsx')).not.toContain("/#explorer-results");
  });
  it('visitor wallet choices are three equal cells with whole words', () => {
    const css = read('../../pages/studio-ide/ideFinish.css');
    expect(css).toMatch(/section\[aria-label='Visitor wallet'\] > \.ide-seg \{ display: grid; grid-template-columns: repeat\(3, minmax\(0, 1fr\)\)/);
    expect(read('../../pages/studio-ide/IdeSim.jsx')).toContain("['other', 'Another']");
  });
});
