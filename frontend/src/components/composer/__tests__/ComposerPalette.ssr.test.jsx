import { describe, it, expect } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import ComposerPalette from '../ComposerPalette.jsx';
import { LEAF_KINDS } from '../../../lib/composer/tree';
import { composerSupport, SUPPORT } from '../../../lib/composer/composerSupport';

// Palette honesty pins (plan I3 gate): every engine kind is VISIBLE; what is
// ADDABLE comes only from the capability facade (composerSupport), never a
// hand-rolled list; kinds the composer cannot deploy today render disabled
// with the honest reason, never hidden. Default node env (no jsdom), so we
// assert SSR markup, the repo's established pattern.

const HERE = dirname(fileURLToPath(import.meta.url));

const render = (props = {}) => renderToStaticMarkup(<ComposerPalette onAdd={() => {}} {...props} />);

// Slice the markup belonging to one palette card via its data-kind attribute.
function card(html, kind) {
  const marker = `data-kind="${kind}"`;
  const i = html.indexOf(marker);
  expect(i, `palette card for "${kind}" must exist`).toBeGreaterThan(-1);
  const j = html.indexOf('data-kind="', i + marker.length);
  return html.slice(i, j === -1 ? html.length : j);
}

// House copy rules (design guide, Integrity Charter).
function expectHouseCopyRules(html) {
  expect(html).not.toContain(String.fromCharCode(0x2014)); // em dash
  expect(html).not.toContain(String.fromCharCode(0x2013)); // en dash
  for (const arrow of ['→', '←', '⇒', '⭨', '➔']) {
    expect(html).not.toContain(arrow);
  }
  expect(html).not.toMatch(/trustless/i);
  expect(html).not.toMatch(/guaranteed/i);
}

describe('ComposerPalette: every kind visible, addability from the facade only', () => {
  it('renders exactly one card per engine leaf kind and hides none', () => {
    const html = render();
    const count = (html.match(/data-kind="/g) || []).length;
    expect(count).toBe(Object.keys(LEAF_KINDS).length);
    for (const kind of Object.keys(LEAF_KINDS)) {
      expect(card(html, kind)).toContain(LEAF_KINDS[kind].label);
    }
  });

  it('pins the facade reality this palette is built on (drift here means re-audit the copy)', () => {
    const support = composerSupport();
    expect([...support.deployEmittable]).toEqual(['hashlock', 'rcsv', 'singlesig', 'timelock']);
    expect([...support.satisfierOnly]).toEqual(['multisig']);
    expect([...support.modelOnly]).toEqual(['oracle']);
  });

  it('deploy-emittable kinds get a live add button', () => {
    const html = render();
    for (const kind of composerSupport().deployEmittable) {
      const c = card(html, kind);
      expect(c).toMatch(/<button[^>]*>/);
      // The disabled ATTRIBUTE renders as disabled="" in SSR (the classname
      // legitimately contains disabled: variant utilities).
      expect(c, `${kind} add button must not be disabled`).not.toContain('disabled=""');
      expect(c).toContain(`aria-label="Add ${LEAF_KINDS[kind].label}"`);
    }
  });

  it('satisfier-only kinds render disabled with the honest spend-only reason, still visible', () => {
    const html = render();
    for (const kind of composerSupport().satisfierOnly) {
      const c = card(html, kind);
      expect(c).toContain('disabled=""');
      expect(c).toContain('aria-disabled="true"');
      expect(c).toMatch(/spend-side support only today/i);
      expect(c).toMatch(/cannot be added or deployed yet/i);
    }
  });

  it('model-only kinds render disabled with the honest model-only reason, still visible', () => {
    const html = render();
    for (const kind of composerSupport().modelOnly) {
      const c = card(html, kind);
      expect(c).toContain('disabled=""');
      expect(c).toContain('aria-disabled="true"');
      expect(c).toMatch(/model only today/i);
      expect(c).toMatch(/cannot be added or deployed yet/i);
    }
  });

  it('availability flows from the injected facade record, not a hand-rolled kind list', () => {
    const real = composerSupport();
    const flipped = {
      ...real,
      kinds: {
        ...real.kinds,
        singlesig: { ...real.kinds.singlesig, support: SUPPORT.MODEL_ONLY },
        multisig: { ...real.kinds.multisig, support: SUPPORT.DEPLOY_EMITTABLE },
      },
    };
    const html = render({ support: flipped });
    expect(card(html, 'singlesig')).toContain('disabled=""');
    expect(card(html, 'multisig')).not.toContain('disabled=""');
  });

  it('a kind with no capability record fails closed to disabled', () => {
    const real = composerSupport();
    const kinds = { ...real.kinds };
    delete kinds.singlesig;
    const html = render({ support: { ...real, kinds } });
    const c = card(html, 'singlesig');
    expect(c).toContain('disabled=""');
    expect(c).toMatch(/capability unknown/i);
  });

  it('tier chips carry honest enforcement hues and full phrases in aria-labels', () => {
    const html = render();
    for (const [kind, meta] of Object.entries(LEAF_KINDS)) {
      const c = card(html, kind);
      if (meta.tier === 'oracle_gated') {
        expect(c).toContain('amber');
        expect(c).toMatch(/aria-label="[^"]*resolver[^"]*"/i);
      } else {
        expect(c).toContain('emerald');
        expect(c).toMatch(/aria-label="[^"]*consensus[^"]*"/i);
      }
    }
  });

  it('obeys the house copy rules', () => {
    expectHouseCopyRules(render());
  });
});

describe('ComposerPalette: source pins', () => {
  const src = readFileSync(join(HERE, '..', 'ComposerPalette.jsx'), 'utf8');

  it('consumes the capability facade', () => {
    expect(src).toMatch(/from '.*composerSupport'/);
    expect(src).toMatch(/support\.kinds/);
  });

  it('hand-rolls no leaf-kind string literals or per-kind branches (addability can only come from the facade)', () => {
    // 'oracle' is deliberately excluded from the literal ban: it is also the
    // canonical Badge VARIANT name for the oracle-attested enforcement chip.
    // The behavioral proof that gating flows from the facade is the injected-
    // support test above; these pins catch the textual smells.
    expect(src).not.toMatch(/['"](singlesig|hashlock|timelock|rcsv|multisig)['"]/);
    expect(src).not.toMatch(/kind\s*[!=]==?\s*['"]/);
  });

  it('uses the shared Badge primitive for tier chips (no local reality chip)', () => {
    expect(src).toMatch(/from '..\/ui\/Badge'/);
  });
});
