import { describe, it, expect, beforeEach, afterAll } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';
import ComposerScriptPreview from '../ComposerScriptPreview.jsx';
import ComposerWorkbench from '../ComposerWorkbench.jsx';
import Composer from '../../../pages/Composer.jsx';
import { leaf, either } from '../../../lib/composer/tree';
import { readPreview } from '../composerPreview';

// SSR honesty pins for the plan I5 script preview: artifacts (redeem hex,
// P2SH lock script, funding payload, canonical form) render ONLY for a live
// valid verdict; every other state shows zero artifacts and zero copy
// affordances; golden-pinned shapes and extrapolated shapes are labeled
// honestly; the emitter-error state is designed, not a crash. Default node
// env (no jsdom): initial SSR markup + source pins for the clipboard wiring
// SSR cannot exercise.

const HERE = dirname(fileURLToPath(import.meta.url));
const FIXTURE = resolve(HERE, '..', '..', '..', '..', '..', 'tests', 'fixtures', 'redeem_golden.json');
const g = JSON.parse(readFileSync(FIXTURE, 'utf8'));
const fi = g.fixed_inputs;

const VALID = { state: 'valid', nowDaa: 87_654_321 };
const HEX = (two) => two.repeat(32);

const htlcTree = () =>
  either(
    leaf('hashlock', { hash32: fi.hash_of_ab32, pubkey: fi.xonly }),
    leaf('timelock', { lock_daa: fi.lock_daa, pubkey: fi.xonly }, 'backstop'),
  );

const render = (preview) => renderToStaticMarkup(<ComposerScriptPreview preview={preview} />);

// React SSR escapes quotes; the canonical form carries double quotes, so
// un-escape before asserting verbatim rendering.
const unescape = (html) =>
  html.replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&amp;/g, '&');

function expectHouseCopyRules(html) {
  expect(html).not.toContain(String.fromCharCode(0x2014)); // em dash
  expect(html).not.toContain(String.fromCharCode(0x2013)); // en dash
  for (const arrow of ['→', '←', '⇒', '⇨', '➔']) {
    expect(html).not.toContain(arrow);
  }
  expect(html).not.toMatch(/trustless/i);
  expect(html).not.toMatch(/guaranteed/i);
}

function expectNoArtifacts(html) {
  expect(html).not.toContain(g.composites.htlc_OR_hashlock_timelock);
  expect(html).not.toContain('aa20');
  expect(html).not.toMatch(/<button/i);
  expect(html).not.toMatch(/[Cc]opy/);
  expect(html).not.toMatch(/data-golden=/);
}

describe('ComposerScriptPreview: valid verdict + golden-pinned shape', () => {
  const root = htlcTree();
  const preview = readPreview(root, VALID);
  const html = render(preview);

  it('renders all four artifacts verbatim (redeem, P2SH lock script, payload, canonical form)', () => {
    expect(html).toContain('data-preview-state="ok"');
    expect(html).toContain(preview.redeemHex);
    expect(html).toContain(preview.p2shScriptHex);
    expect(html).toContain(preview.payloadHex);
    expect(unescape(html)).toContain(preview.canonicalForm);
    expect(preview.redeemHex).toBe(g.composites.htlc_OR_hashlock_timelock); // golden, not self-referential
  });

  it('carries the persistent preview-only banner with the exact honest copy', () => {
    expect(html).toMatch(/Preview only\. Deploy is not yet wired for composed covenants\./);
  });

  it('labels the shape as byte-checked against captured ground truth', () => {
    expect(html).toContain('data-golden="pinned"');
    expect(html).toMatch(/byte-checked/i);
    expect(html).not.toMatch(/not golden-verified/i);
  });

  it('offers one real labeled copy button per artifact (a11y: real buttons, honest aria-labels)', () => {
    for (const label of [
      'Copy the redeem script hex',
      'Copy the P2SH lock script hex',
      'Copy the funding payload hex',
      'Copy the canonical form',
    ]) {
      expect(html).toContain(`aria-label="${label}"`);
    }
    expect(html).not.toContain('role="button"');
    expect(html).not.toMatch(/<input|<select|<textarea|<form/i);
  });

  it('renders hex in mono and the byte count as a data numeral', () => {
    expect(html).toContain('font-mono');
    expect(preview.byteLength).toBe(g.composites.htlc_OR_hashlock_timelock.length / 2);
    expect(html).toMatch(new RegExp(`num[^>]*>\\s*${preview.byteLength}\\s*<`));
  });

  it('obeys the house copy rules', () => {
    expectHouseCopyRules(html);
  });
});

describe('ComposerScriptPreview: valid verdict + shape with NO golden coverage', () => {
  const root = either(
    leaf('hashlock', { hash32: HEX('ab'), pubkey: HEX('cd') }),
    leaf('rcsv', { min_sequence: 4320, pubkey: HEX('ee') }, 'backstop'),
  );
  const preview = readPreview(root, VALID);
  const html = render(preview);

  it('still renders the artifacts (the engine emits real bytes)', () => {
    expect(html).toContain('data-preview-state="ok"');
    expect(html).toContain(preview.redeemHex);
  });

  it('says NOT golden-verified, honestly and explicitly, never silence', () => {
    expect(html).toContain('data-golden="extrapolated"');
    expect(html).toMatch(/not golden-verified/i);
    expect(html).toMatch(/extrapolat/i);
    expect(html).not.toContain('data-golden="pinned"');
  });

  it('keeps the preview-only banner and house copy rules', () => {
    expect(html).toMatch(/Preview only\. Deploy is not yet wired for composed covenants\./);
    expectHouseCopyRules(html);
  });
});

describe('ComposerScriptPreview: locked states render ZERO artifacts (no stale previews)', () => {
  const root = htlcTree();

  it.each([
    ['empty verdict', { state: 'empty' }],
    ['unavailable verdict', { state: 'unavailable', reason: 'the node status feed returned HTTP 503' }],
    ['invalid verdict', { state: 'invalid', errors: ['e'], nowDaa: 1 }],
    ['unknown verdict', { state: 'garbage' }],
    ['missing verdict', undefined],
  ])('%s: locked, reasoned, artifact-free', (_name, verdict) => {
    const html = render(readPreview(root, verdict));
    expect(html).toContain('data-preview-state="locked"');
    expectNoArtifacts(html);
    expectHouseCopyRules(html);
  });

  it('a missing preview prop fails closed to locked (defense for direct mounts)', () => {
    const html = renderToStaticMarkup(<ComposerScriptPreview />);
    expect(html).toContain('data-preview-state="locked"');
    expectNoArtifacts(html);
  });
});

describe('ComposerScriptPreview: designed emitter-error state', () => {
  const preview = readPreview(leaf('multisig', { pubkeys: [HEX('aa')], required: 1 }), VALID);
  const html = render(preview);

  it('shows the honest error with the engine message verbatim, and no artifacts', () => {
    expect(preview.state).toBe('error');
    expect(html).toContain('data-preview-state="error"');
    expect(unescape(html)).toContain(preview.error);
    expect(html).toMatch(/cannot preview this composition/i);
    expect(html).not.toContain('aa20');
    expect(html).not.toMatch(/[Cc]opy the/);
  });

  it('obeys the house copy rules', () => {
    expectHouseCopyRules(html);
  });
});

describe('ComposerWorkbench: assembled gating proof (no artifacts before a live valid verdict)', () => {
  it('SSR of a perfectly valid golden-shaped tree stays locked: no reading has arrived yet', () => {
    const html = renderToStaticMarkup(<ComposerWorkbench initialRoot={htlcTree()} />);
    expect(html).toContain('data-preview-state="locked"');
    expect(html).not.toContain(g.composites.htlc_OR_hashlock_timelock);
    expect(html).not.toContain('data-preview-state="ok"');
    expect(html).not.toMatch(/Preview only\./);
  });

  it('empty workbench renders the locked preview panel with no artifacts', () => {
    const html = renderToStaticMarkup(<ComposerWorkbench />);
    expect(html).toContain('data-preview-state="locked"');
    expect(html).not.toMatch(/data-golden=/);
  });
});

describe('source pins: derivation purity and clipboard wiring SSR cannot exercise', () => {
  const workbenchSrc = readFileSync(join(HERE, '..', 'ComposerWorkbench.jsx'), 'utf8');
  const previewSrc = readFileSync(join(HERE, '..', 'ComposerScriptPreview.jsx'), 'utf8');

  it('the workbench derives the preview via useMemo from BOTH the tree and the verdict (never cached)', () => {
    expect(workbenchSrc).toMatch(/useMemo\(\(\) => readPreview\(root, validation\), \[root, validation\]\)/);
  });

  it('the preview component uses the canonical clipboard helper with the canonical dwell', () => {
    expect(previewSrc).toMatch(/from '\.\.\/\.\.\/lib\/copy'/);
    expect(previewSrc).toMatch(/copyToClipboard\(/);
    expect(previewSrc).toMatch(/COPY_DWELL_MS\.inline/);
  });

  it('the preview component holds no artifact state: render is a pure function of the prop', () => {
    expect(previewSrc).not.toMatch(/useState\([^)]*(hex|preview|artifact)/i);
    expect(previewSrc).not.toMatch(/useEffect|localStorage|sessionStorage/);
  });
});

describe('Composer page copy: preview is live but gated; deploy still is not', () => {
  const orig = import.meta.env.VITE_COVEX_COMPOSER;
  beforeEach(() => {
    import.meta.env.VITE_COVEX_COMPOSER = '1';
  });
  afterAll(() => {
    if (orig === undefined) delete import.meta.env.VITE_COVEX_COMPOSER;
    else import.meta.env.VITE_COVEX_COMPOSER = orig;
  });

  const renderPage = () =>
    renderToStaticMarkup(
      <MemoryRouter initialEntries={['/composer']}>
        <Composer />
      </MemoryRouter>,
    );

  it('frames the preview as unlocked ONLY by a passing check, and display-only', () => {
    const html = renderPage();
    expect(html).toMatch(/until that check passes, script preview and deploy are not yet functional/i);
    expect(html).toMatch(/display-only preview/i);
    expect(html).toMatch(/nothing on this page can move funds/i);
  });

  it('the empty page shows the locked preview panel and zero artifacts', () => {
    const html = renderPage();
    expect(html).toContain('data-preview-state="locked"');
    expect(html).not.toContain('aa20');
    expect(html).not.toMatch(/data-golden=/);
  });
});
