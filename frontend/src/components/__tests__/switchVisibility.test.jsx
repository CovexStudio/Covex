import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// A toggle that looks OFF while it is ON is not cosmetic here: the Add Oracle switch
// decides what a covenant DECLARES, and in light mode an enabled switch was
// indistinguishable from a disabled one. (The defect was found on the Add ZK switch
// beside it, which went with the ZK on 2026-09-07; the styling contract it exposed
// belongs to every switch on the page.)
//
// Cause worth remembering: index.css carries a blanket
// `.light [class*="bg-kaspa-green/"] { background-color: rgba(15,118,110,0.04) !important }`
// written for faint decorative fills. It matches EVERY opacity-suffixed brand
// background, so the switch's deliberately strong `bg-kaspa-green/80` ON state was
// flattened to a 4% wash. Any component that needs a real branded surface in light
// mode must own a hook class instead of an alpha utility.

const CSS = readFileSync(fileURLToPath(new URL('../../index.css', import.meta.url)), 'utf8');
// Source-level assertions only: the page's SSR render is already covered by
// silverTerminalDefaults.test.jsx (which supplies the providers Sandbox needs),
// and what this file grades is the STYLING CONTRACT, which lives in the source.
const SANDBOX_SRC = readFileSync(fileURLToPath(new URL('../../pages/Sandbox.jsx', import.meta.url)), 'utf8');

describe('the Build page toggles are visibly on in BOTH themes', () => {
  it('renders switches through the hook class, not an alpha brand utility', () => {
    expect(SANDBOX_SRC).toContain('covex-switch');
    // The flattened utility must not come back: it is invisible in light mode.
    expect(SANDBOX_SRC).not.toContain('bg-kaspa-green/80');
  });

  it('defines a light-mode ON track that is a real colour, not a 4 percent wash', () => {
    expect(CSS).toMatch(/\.light\s+\.covex-switch\.is-on\s*\{[^}]*background-color:\s*var\(--lm-brand\)\s*!important/);
  });

  it('defines a light-mode OFF track distinct from the card behind it', () => {
    expect(CSS).toMatch(/\.light\s+\.covex-switch\s*\{[^}]*background-color:\s*#cbd5e1\s*!important/);
  });

  it('drives the ON state from an explicit class, so the paint cannot depend on a cascade race', () => {
    // An [aria-checked="true"] selector matched the element and carried !important
    // yet still lost the cascade in the real page; the class is deterministic.
    expect(SANDBOX_SRC).toContain("is-on");
    expect(SANDBOX_SRC).toContain('aria-checked={active}');
  });

  it('keeps the accessible state and the painted state on the same source of truth', () => {
    // `active` drives BOTH aria-checked and the is-on class in one expression, so a
    // switch can never announce one state and paint the other.
    expect(SANDBOX_SRC).toMatch(/covex-switch\$\{active \? ' is-on' : ''\}/);
  });
});
