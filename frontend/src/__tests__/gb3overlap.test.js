// gb3overlap (owner t174u): the terminal header wraps safely, Argent has the SilverScript caret, and the overlap safety sheet is loaded.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
const here = path.dirname(new URL(import.meta.url).pathname);
const read = (p) => fs.readFileSync(path.join(here, '..', p), 'utf8');
const argent = read('components/ArgentPanel.jsx');
const argentCss = read('components/argentTerminal.css');
const buildCss = read('pages/buildTerminal.css');
const safe = read('overlapSafe.css');
const main = read('main.jsx');
const DASH = /[\u2013\u2014]/;

describe('terminal header never overlaps', () => {
  it('the row wraps and every part can shrink, with the label above the select when short', () => {
    expect(buildCss).toContain('gb3overlap');
    expect(buildCss).toMatch(/\.term-starter \{[^}]*flex-wrap: wrap[^}]*min-width: 0/);
    expect(buildCss).toMatch(/\.term-starter-select \{[^}]*min-width: 0[^}]*text-overflow: ellipsis/);
    expect(buildCss).toMatch(/\.silver-lane-btn\.silver-lane-btn \{[^}]*height: auto !important/);
    expect(buildCss).toMatch(/\.silver-actions \{[^}]*flex-wrap: wrap/);
  });
});

describe('one thin Kaspa green caret in both terminals, and Argent opens empty', () => {
  const sandbox = read('pages/Sandbox.jsx');
  it('Argent keeps one custom caret, a 2px bar that hides while focused, and reduced motion is honoured', () => {
    expect(argent).toContain('className="silver-prompt-caret argent-caret"');
    expect(argentCss).toMatch(/\.argent-caret \{[^}]*width: 2px[^}]*background: #49eacb/);
    expect(argentCss).toContain('.argent-scroll:focus-within .argent-caret { display: none; }');
    expect(argentCss).toContain('.argent-editor { caret-color: #49eacb; caret-shape: bar; }');
    expect(argentCss).toContain('prefers-reduced-motion: no-preference');
    expect(argentCss).toContain('prefers-reduced-motion: reduce');
    expect(argentCss).toContain('html body .argent-shell textarea.argent-editor { caret-color: #49eacb !important; caret-shape: bar !important; }');
    expect(argentCss).not.toContain('is-blank');
  });
  it('SilverScript uses the same bar and the same colour, never a block', () => {
    expect(buildCss).toMatch(/#build-editor#build-editor \.silver-prompt-caret \{[^}]*width: 2px[^}]*background: #49eacb/);
    expect(buildCss).toContain('.silver-scroll:focus-within .silver-prompt-caret { display: none; }');
    expect(buildCss).toMatch(/textarea\.silver-code\.silver-code \{ caret-color: #49eacb !important; caret-shape: bar !important; \}/);
  });
  it('Argent opens with no prewritten text and nothing restored', () => {
    expect(argent).not.toContain('placeholder=');
    expect(argent).not.toContain('PLACEHOLDER');
    expect(argent).not.toContain('Pick an example');
    expect(argent).not.toContain('CounterState');
    expect(sandbox).not.toContain('readStoredArgent()');
    expect(sandbox).toContain("useState('')");
  });
});

describe('the overlap safety sheet', () => {
  it('is loaded by the app and keeps the house rules', () => {
    expect(main).toContain("import './overlapSafe.css'");
    expect(safe).not.toMatch(DASH);
    expect(safe).not.toMatch(/\u2022/);
    expect(safe.replace(/grid-template/g, '')).not.toMatch(/template/i);
    expect(safe).not.toMatch(/::before|::after/);
  });
});
