import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (rel) => readFileSync(resolve(SRC, rel), 'utf8');
const DASH = /[\u2013\u2014]/;
const SLOP = /\b(unlock|empower|seamless(ly)?|revolutionary|next-gen(eration)?|cutting-edge|robust|frictionless|ecosystem|reimagine|harness|elevate|comprehensive|leverage)\b/i;

describe('no status dots, bullets or bars before labels', () => {
  const css = ['styles/siteCraft.css', 'styles/covex-ds.css', 'sites/claimedCraft.css', 'sites/siteThemes.css', 'pages/developersCraft.css', 'pages/studioCraft.css'];
  it('draws no bar before an eyebrow or label', () => {
    expect(read('styles/covex-ds.css')).not.toMatch(/\.cx-eyebrow::before/);
    expect(read('sites/claimedCraft.css')).not.toMatch(/\.cs-label::before/);
    expect(read('sites/siteThemes.css')).not.toMatch(/\.cs-panel::before \{[^}]*width: 28px/);
  });
  it('keeps list items free of drawn bullets', () => {
    expect(read('pages/developersCraft.css')).not.toMatch(/li::before/);
    for (const f of css) {
      const t = read(f);
      expect(t, f).not.toMatch(/list-style(-type)?:\s*(disc|circle|square)/);
      expect(t, f).not.toMatch(/content:\s*['"][\u2022\u25cf\u00b7]['"]/);
    }
  });
  it('shows plain feature rows on Pricing and Build starts with a plain heading', () => {
    const pricing = read('pages/Pricing.jsx');
    expect(pricing).toContain('pricing-feature');
    expect(pricing).not.toMatch(/<Check size=\{14\}/);
    expect(read('pages/Sandbox.jsx')).not.toContain('className="build-kicker');
    expect(read('pages/studio-ide/StudioLanding.jsx')).toContain('<h1 className="bd-heading">Build<span> a <strong>covenant</strong>');
  });
});

describe('copy pass', () => {
  it('has no dashes, slop words or the word template on the rewritten pages', () => {
    for (const f of ['pages/About.jsx', 'pages/Pricing.jsx', 'components/TierTransparency.jsx', 'components/ClaimForm.jsx', 'components/BuildClaim.jsx', 'pages/Readme.jsx']) {
      const t = read(f).replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
      expect(t, f).not.toMatch(DASH);
      expect(t, f).not.toMatch(SLOP);
      expect(t, f).not.toMatch(/template/i);
    }
  });
  it('names event kinds in plain words', () => {
    const t = read('sites/siteKinds.js');
    expect(t).toContain("'KAS price event'");
    expect(t).not.toContain('Event, KAS price');
  });
  it('keeps reading page item titles plain', () => {
    expect(read('lib/mintTitles.js')).toContain("el.tagName === 'H3' && el.closest(READING)");
  });
});
