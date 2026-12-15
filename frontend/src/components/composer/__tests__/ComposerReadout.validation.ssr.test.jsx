import { describe, it, expect, beforeEach, afterAll } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import ComposerWorkbench from '../ComposerWorkbench.jsx';
import ComposerReadout from '../ComposerReadout.jsx';
import Composer from '../../../pages/Composer.jsx';
import { validateAlwaysSpendable } from '../../../lib/composer/validate';
import { addLeaf, updateLeafParamAt, readComposition } from '../composerTreeState';
import { readValidation, DAA_PENDING_REASON } from '../composerValidation';

// SSR honesty pins for the plan I4 validation gate: the verdict panel renders
// valid / invalid / degraded states honestly, the engine's errors appear
// verbatim, the degraded (DAA-unavailable) state can NEVER read as valid, and
// the deploy-facing CTA is a real disabled button in every state. Default node
// env (no jsdom): initial SSR markup + source pins for the live wiring that
// SSR cannot exercise (interval refresh, network-change reset, stale-response
// guard).

const HERE = dirname(fileURLToPath(import.meta.url));
const HEX = (two) => two.repeat(32);
const NET = 'testnet-12';

const live = (nowDaa, fetchedAtMs = 0) => ({ state: 'live', nowDaa, network: NET, fetchedAtMs });

function validTree() {
  let root = addLeaf(null, 'hashlock').root;
  root = updateLeafParamAt(root, [0], 'hash32', HEX('ab')).root;
  root = updateLeafParamAt(root, [0], 'pubkey', HEX('cd')).root;
  root = updateLeafParamAt(root, [1], 'pubkey', HEX('ee')).root;
  return root;
}

const renderReadout = (root, validation) =>
  renderToStaticMarkup(<ComposerReadout reading={readComposition(root)} validation={validation} />);

// React SSR escapes quotes; the engine's errors carry double quotes around
// param names, so un-escape before asserting verbatim passthrough.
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

function ctaTag(html) {
  const m = html.match(/<button[^>]*data-cta="composer-next"[^>]*>/g) || [];
  expect(m, 'exactly one next-step CTA').toHaveLength(1);
  return m[0];
}

describe('ComposerReadout: valid verdict', () => {
  const root = validTree();
  const html = renderReadout(root, readValidation(root, live(87_654_321), 0));

  it('renders the valid state with the nowDaa it was checked against', () => {
    expect(html).toContain('data-validation-state="valid"');
    expect(html).toMatch(/passes the always-spendable check/i);
    expect(html).toContain('87654321');
  });

  it('keeps the CTA disabled even when valid, saying deploy is not wired yet', () => {
    const cta = ctaTag(html);
    expect(cta).toContain('disabled=""');
    expect(cta).toContain('data-cta-state="validated-unwired"');
    expect(html).toMatch(/validation passed/i);
    expect(html).toMatch(/not wired/i);
  });

  it('obeys the house copy rules', () => {
    expectHouseCopyRules(html);
  });
});

describe('ComposerReadout: invalid verdict (engine errors verbatim)', () => {
  const root = addLeaf(null, 'hashlock').root; // blank params: several engine errors
  const engine = validateAlwaysSpendable(root, { nowDaa: 4_000 });
  const html = renderReadout(root, readValidation(root, live(4_000), 0));

  it('renders the invalid state with every engine error string, unedited', () => {
    expect(engine.ok).toBe(false);
    expect(engine.errors.length).toBeGreaterThan(0);
    expect(html).toContain('data-validation-state="invalid"');
    for (const err of engine.errors) {
      expect(unescape(html)).toContain(err);
    }
  });

  it('names the nowDaa the check ran at and never claims validity', () => {
    expect(html).toContain('4000');
    expect(html).not.toContain('data-validation-state="valid"');
    expect(html).not.toMatch(/passes the always-spendable check/i);
  });

  it('blocks the CTA with the invalid reason', () => {
    const cta = ctaTag(html);
    expect(cta).toContain('disabled=""');
    expect(cta).toContain('data-cta-state="blocked-invalid"');
    expect(html).not.toMatch(/validation passed/i);
  });

  it('obeys the house copy rules', () => {
    expectHouseCopyRules(html);
  });
});

describe('ComposerReadout: degraded state when DAA is unavailable (fail-closed)', () => {
  const root = validTree(); // the tree itself is VALID; only the network reading is missing
  const reading = { state: 'unavailable', reason: 'the node status feed returned HTTP 503', network: NET };
  const html = renderReadout(root, readValidation(root, reading, 0));

  it('renders the degraded panel with the transport reason verbatim', () => {
    expect(html).toContain('data-validation-state="unavailable"');
    expect(unescape(html)).toContain(reading.reason);
    expect(html).toMatch(/fails closed/i);
  });

  it('NEVER shows a valid verdict without a live reading, even for a valid tree', () => {
    expect(html).not.toContain('data-validation-state="valid"');
    expect(html).not.toMatch(/passes the always-spendable check/i);
    expect(html).not.toMatch(/validation passed/i);
  });

  it('gates the CTA off with the network reason', () => {
    const cta = ctaTag(html);
    expect(cta).toContain('disabled=""');
    expect(cta).toContain('data-cta-state="blocked-network"');
  });

  it('a stale live reading renders the same degraded state', () => {
    const staleHtml = renderReadout(root, readValidation(root, live(1_000, 0), 10 ** 12));
    expect(staleHtml).toContain('data-validation-state="unavailable"');
    expect(staleHtml).not.toContain('data-validation-state="valid"');
  });

  it('a missing validation prop fails closed to the degraded state (readout-level defense)', () => {
    const bare = renderToStaticMarkup(<ComposerReadout reading={readComposition(root)} />);
    expect(bare).toContain('data-validation-state="unavailable"');
    expect(bare).not.toContain('data-validation-state="valid"');
  });

  it('obeys the house copy rules', () => {
    expectHouseCopyRules(html);
  });
});

describe('ComposerReadout: empty state', () => {
  const html = renderReadout(null, readValidation(null, { state: 'pending' }, 0));

  it('explains the check without claiming any verdict', () => {
    expect(html).toContain('data-validation-state="empty"');
    expect(html).toMatch(/runs automatically once you add a condition/i);
    expect(html).not.toContain('data-validation-state="valid"');
  });

  it('gates the CTA off until something exists to validate', () => {
    const cta = ctaTag(html);
    expect(cta).toContain('disabled=""');
    expect(cta).toContain('data-cta-state="blocked-empty"');
  });
});

describe('ComposerWorkbench: initial SSR is fail-closed (no reading has arrived yet)', () => {
  it('renders the degraded validation state before any fetch, even for a valid tree', () => {
    const html = renderToStaticMarkup(<ComposerWorkbench initialRoot={validTree()} />);
    expect(html).toContain('data-validation-state="unavailable"');
    expect(unescape(html)).toContain(DAA_PENDING_REASON);
    expect(html).not.toContain('data-validation-state="valid"');
    expect(html).not.toMatch(/passes the always-spendable check/i);
  });
});

describe('Composer page copy: validation is live now; preview/deploy still are not', () => {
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

  it('names the always-spendable check as live and fail-closed, and no longer lists validation as unbuilt', () => {
    const html = renderPage();
    expect(html).toMatch(/always-spendable check/i);
    expect(html).toMatch(/fails closed/i);
    expect(html).not.toMatch(/validation[^.]{0,160}not yet functional/i);
    expect(html).toMatch(/script preview and deploy are not yet functional/i);
  });

  it('still promises that nothing on the page can move funds', () => {
    const html = renderPage();
    expect(html).toMatch(/nothing on this page can move funds/i);
    expect(html).toMatch(/cannot deploy from this page yet/i);
  });
});

describe('source pins: live wiring SSR cannot exercise', () => {
  const workbenchSrc = readFileSync(join(HERE, '..', 'ComposerWorkbench.jsx'), 'utf8');
  const hookSrc = readFileSync(join(HERE, '..', 'useNowDaa.js'), 'utf8');

  it('the workbench derives the verdict via useMemo from BOTH the tree and the live reading', () => {
    expect(workbenchSrc).toMatch(/useNowDaa\(\)/);
    expect(workbenchSrc).toMatch(/useMemo\(\(\) => readValidation\(root, daaReading\), \[root, daaReading\]\)/);
  });

  it('the hook polls on the pinned cadence and cleans up after itself', () => {
    expect(hookSrc).toMatch(/setInterval\(/);
    expect(hookSrc).toMatch(/NOW_DAA_REFRESH_MS/);
    expect(hookSrc).toMatch(/clearInterval\(/);
  });

  it('the hook resets to the fail-closed pending reading on a network switch', () => {
    expect(hookSrc).toMatch(/onNetworkChange\(/);
    expect(hookSrc).toMatch(/setReading\(NOW_DAA_PENDING\)/);
  });

  it('the hook refuses out-of-order responses (an old fetch can never overwrite a newer reading)', () => {
    expect(hookSrc).toMatch(/ticket === seq/);
  });

  it('the hook reads the network from the app plumbing, not a private copy', () => {
    expect(hookSrc).toMatch(/from '\.\.\/WalletContext'/);
    expect(hookSrc).toMatch(/getCurrentNetwork\(\)/);
  });
});
