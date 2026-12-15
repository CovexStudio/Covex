import { describe, it, expect } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import ComposerWorkbench from '../ComposerWorkbench.jsx';
import ComposerReadout from '../ComposerReadout.jsx';
import { LEAF_KINDS, MAX_DEPTH, either, leaf, leaves } from '../../../lib/composer/tree';
import { describe as describeTree } from '../../../lib/composer/describe';
import { composerSupport } from '../../../lib/composer/composerSupport';
import {
  addLeaf,
  createBackstopLeaf,
  updateLeafParamAt,
  readComposition,
} from '../composerTreeState';

// SSR honesty pins for the assembled composer workbench (plan I3 gate):
// locked backstop rendered and not removable, live describe output on screen,
// TrustBadge-sourced enforcement reality, honest empty/invalid states, a11y
// basics (real buttons, labeled inputs). Default node env (no jsdom): we
// assert initial SSR markup per tree state; the state transitions themselves
// are covered in composerTreeState.test.js.

const HERE = dirname(fileURLToPath(import.meta.url));
const HEX = (two) => two.repeat(32);

const render = (initialRoot = null) =>
  renderToStaticMarkup(<ComposerWorkbench initialRoot={initialRoot} />);

const gatedTree = () => {
  let root = addLeaf(null, 'hashlock').root;
  root = updateLeafParamAt(root, [0], 'hash32', HEX('ab')).root;
  root = updateLeafParamAt(root, [0], 'pubkey', HEX('cd')).root;
  root = updateLeafParamAt(root, [1], 'pubkey', HEX('ee')).root;
  return root;
};

function expectHouseCopyRules(html) {
  expect(html).not.toContain(String.fromCharCode(0x2014)); // em dash
  expect(html).not.toContain(String.fromCharCode(0x2013)); // en dash
  for (const arrow of ['→', '←', '⇒', '⭨', '➔']) {
    expect(html).not.toContain(arrow);
  }
  expect(html).not.toMatch(/trustless/i);
  expect(html).not.toMatch(/guaranteed/i);
}

describe('ComposerWorkbench: honest empty state', () => {
  it('renders designed empty canvas and readout with no inputs and a facade-driven quick start', () => {
    const html = render(null);
    expect(html).toMatch(/no conditions yet/i);
    expect(html).toMatch(/nothing to describe yet/i);
    expect(html).not.toMatch(/<input|<select|<textarea|<form/i);
    expect(html).toContain('glass-panel');
    const first = composerSupport().deployEmittable[0];
    expect(html).toContain(`Add ${LEAF_KINDS[first].label}`);
    // Honest zero: the depth meter reads 0, not blank.
    expect(html).toMatch(/Depth[\s\S]{0,80}?>0</);
  });
});

describe('ComposerWorkbench: locked backstop rendering', () => {
  it('shows the auto-inserted backstop as visibly locked with the explanation, and offers no remove control for it', () => {
    const html = render(gatedTree());
    expect(html).toContain('data-role="backstop"');
    expect(html).toContain('Locked backstop');
    expect(html).toMatch(/unlocks for removal only when no condition depends on a secret/i);
    // Exactly one removable node in this tree (the hashlock); never the backstop.
    const removes = html.match(/aria-label="Remove [^"]*"/g) || [];
    expect(removes).toHaveLength(1);
    expect(removes[0]).not.toMatch(/backstop/i);
  });

  it('renders the backstop as removable once nothing gates the funds', () => {
    const root = either(leaf('singlesig', { pubkey: HEX('aa') }), createBackstopLeaf(HEX('bb')));
    const html = render(root);
    expect(html).not.toContain('Locked backstop');
    expect(html).toContain('aria-label="Remove refund backstop"');
  });

  it('disables the ALL-of switch on the group that holds the locked backstop, with the reason', () => {
    let root = gatedTree();
    // A second, backstop-free group must keep its live toggle for contrast.
    root = { ...root, children: [{ node: 'and', children: [root.children[0]] }, root.children[1]] };
    const html = render(root);
    const toggles = html.match(/<button[^>]*aria-label="[^"]*[Ss]witch this group[^"]*"[^>]*>/g) || [];
    expect(toggles).toHaveLength(2);
    const rootToggle = toggles.find((t) => t.includes('Cannot switch'));
    const freeToggle = toggles.find((t) => !t.includes('Cannot switch'));
    expect(rootToggle, 'root group toggle must be blocked').toBeTruthy();
    expect(rootToggle).toContain('disabled=""'); // the real attribute, not the disabled: class variants
    expect(rootToggle).toMatch(/EITHER path/);
    expect(freeToggle, 'backstop-free group toggle must stay live').toBeTruthy();
    expect(freeToggle).not.toContain('disabled=""');
  });
});

describe('ComposerWorkbench: live describe + TrustBadge readout', () => {
  it('renders the engine description, summary and the canonical on-chain TrustBadge', () => {
    const root = gatedTree();
    const html = render(root);
    expect(html).toContain(describeTree(root));
    expect(html).toMatch(/2 conditions/);
    expect(html).toContain('>On-chain<'); // the canonical TrustBadge word, from lib/enforcement-palette.js
    expect(html).toContain('Kaspa consensus enforces the spend rule'); // enforcementLabel via summarize
  });

  it('the description tracks the tree: different trees render their own reading, never the other one', () => {
    const a = gatedTree();
    const b = addLeaf(a, 'singlesig').root;
    const descA = describeTree(a);
    const descB = describeTree(b);
    expect(descA).not.toBe(descB);
    const htmlA = render(a);
    const htmlB = render(b);
    expect(htmlA).toContain(descA);
    expect(htmlA).not.toContain(descB);
    expect(htmlB).toContain(descB);
  });

  it('labels every leaf param with a matching input (a11y + params through the Input primitive)', () => {
    const root = gatedTree();
    const html = render(root);
    const expected = leaves(root).reduce((n, lf) => n + LEAF_KINDS[lf.kind].params.length, 0);
    expect((html.match(/<input/g) || []).length).toBe(expected);
    expect((html.match(/<label/g) || []).length).toBe(expected);
    for (const m of html.match(/<label[^>]*for="([^"]+)"/g) || []) {
      const id = m.match(/for="([^"]+)"/)[1];
      expect(html, `input for label ${id}`).toContain(`id="${id}"`);
    }
  });

  it('shows the depth meter against the engine cap', () => {
    const html = render(gatedTree());
    expect(html).toMatch(/Depth/);
    expect(html).toContain(String(MAX_DEPTH));
    expect(html).toContain('num');
  });
});

describe('ComposerReadout: invalid state is honest, never stale', () => {
  it('renders the designed invalid panel with the error and no description or tier claim', () => {
    const bomb = {
      node: 'leaf',
      kind: 'hashlock',
      role: 'primary',
      get params() {
        throw new Error('intentionally broken node');
      },
    };
    const html = renderToStaticMarkup(<ComposerReadout reading={readComposition(bomb)} />);
    expect(html).toMatch(/cannot be described right now/i);
    expect(html).toContain('intentionally broken node');
    expect(html).not.toContain('>On-chain<');
    expect(html).not.toMatch(/reveal the secret/);
  });

  it('always carries the honest no-deploy note, in every state', () => {
    for (const reading of [readComposition(null), readComposition(gatedTree())]) {
      const html = renderToStaticMarkup(<ComposerReadout reading={reading} />);
      expect(html).toMatch(/cannot deploy from this page yet/i);
      expect(html).toMatch(/nothing on this page can move funds/i);
    }
  });
});

describe('ComposerWorkbench: a11y basics and copy rules', () => {
  it('interactive controls are real buttons (no ARIA button fakes) and a live status region exists', () => {
    const html = render(gatedTree());
    expect(html).not.toContain('role="button"');
    expect(html).toContain('role="status"');
    expect(html).toContain('aria-live="polite"');
  });

  it('obeys the house copy rules in empty, gated and unlocked states', () => {
    expectHouseCopyRules(render(null));
    expectHouseCopyRules(render(gatedTree()));
    expectHouseCopyRules(
      render(either(leaf('singlesig', { pubkey: HEX('aa') }), createBackstopLeaf(HEX('bb')))),
    );
  });
});

describe('ComposerWorkbench: source pins', () => {
  const src = readFileSync(join(HERE, '..', 'ComposerWorkbench.jsx'), 'utf8');

  it('derives the reading from the tree on every render; no stored description to go stale', () => {
    expect(src).toMatch(/readComposition\(/);
    expect(src).toMatch(/useMemo/);
    expect(src).not.toMatch(/useState\([^)]*[Dd]escription/);
  });

  it('state stays local to the page: no global stores', () => {
    expect(src).not.toMatch(/createContext|useContext|zustand|redux|localStorage|sessionStorage/);
  });
});
