import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';

// WalletContext transitively pulls bare kaspa-wasm (unresolvable under vitest's
// node env); mock it exactly like the other page tests do. BuildDeploy (mounted
// by the Sandbox) reads useWallet + getCurrentNetwork.
vi.mock('../../components/WalletContext', () => ({
  useWallet: () => ({ address: '', canSignCovenant: false, covenantSignReason: null, signCovenantDeploy: vi.fn() }),
  getCurrentNetwork: () => 'mainnet',
}));

const { default: SilverTerminal } = await import('../SilverTerminal.jsx');
const { default: Sandbox, OraclePanel } = await import('../../pages/Sandbox.jsx');

// Pin for the Build page's default editor state (successor to the iter-03 pin).
//
// The old starter buffer and Examples menu are gone (owner directive 2026-08-13:
// the editor starts EMPTY, examples return later as reference material), so the
// surfaces a visitor reads are the placeholder, the add-on injection templates in
// lib/silverSource.js, and whatever the page renders. The banned chance-cluster
// noun must not reach any of them, and every VerifyPayout sample must pass its
// arguments in the order the compiler reads them (source, recipient, amount:
// backend/src/compiler.rs parse_outcomes).

const TERMINAL_SRC = readFileSync(new URL('../SilverTerminal.jsx', import.meta.url), 'utf8');
const SANDBOX_SRC = readFileSync(new URL('../../pages/Sandbox.jsx', import.meta.url), 'utf8');
const INJECTOR_SRC = readFileSync(new URL('../../lib/silverSource.js', import.meta.url), 'utf8');

const pageHtml = renderToStaticMarkup(
  <MemoryRouter>
    <Sandbox />
  </MemoryRouter>
);
const terminalHtml = renderToStaticMarkup(
  <MemoryRouter>
    <SilverTerminal code="" onCodeChange={() => {}} />
  </MemoryRouter>
);

// Assembled from fragments for the same reason the gate script does it: this file
// must be able to pass the scan it enforces. Whole-word only, exactly as
// CL1_CHANCE matches it, so container words are never false positives.
const CHANCE_NOUN = new RegExp(`\\b${'po' + 't'}s?\\b`, 'i');

describe('the Build page default state', () => {
  it('renders the editor and its add-on section, so this file grades something real', () => {
    // The single visible heading now belongs to StudioLanding. The browser
    // suite checks its text, uniqueness and position above the workbench.
    expect(pageHtml).not.toContain('<h1');
    expect(pageHtml).toContain('aria-label="Build workspace"');
    expect(pageHtml).toContain('Add Oracle');
    expect(pageHtml).toContain('SilverScript');
    expect(pageHtml).toContain('Compile');
    // The proof-declaration section went with the ZK on 2026-09-07. Asserted as an
    // ABSENCE here, not just dropped from the list above, so the section cannot return
    // to a page whose compiler no longer reads the directive it wrote.
    expect(pageHtml).not.toContain('Add ZK');
  });

  it('carries no filename chip in the title bar (owner ruling: the terminal is not a file)', () => {
    expect(pageHtml).not.toContain('covenant.silver');
    expect(terminalHtml).not.toContain('covenant.silver');
  });

  it('starts with an EMPTY buffer: no pre-filled covenant, no examples menu', () => {
    // The textarea carries no covenant text; only the placeholder teaches syntax.
    expect(pageHtml).not.toContain('Covenant MyEscrow');
    expect(terminalHtml).not.toContain('Examples');
    expect(TERMINAL_SRC).not.toContain('const EXAMPLES');
    expect(TERMINAL_SRC).not.toContain('const STARTER');
    expect(TERMINAL_SRC).toContain('placeholder=');
  });

  it('carries no chance-cluster vocabulary in what it renders', () => {
    expect(pageHtml).not.toMatch(CHANCE_NOUN);
    expect(terminalHtml).not.toMatch(CHANCE_NOUN);
  });

  it('carries none in any of the three source files either', () => {
    for (const src of [TERMINAL_SRC, SANDBOX_SRC, INJECTOR_SRC]) {
      const codeAndCopy = src.split('\n')
        .filter((l) => !l.trim().startsWith('//') && !l.trim().startsWith('*'))
        .join('\n');
      expect(codeAndCopy).not.toMatch(CHANCE_NOUN);
    }
  });

  it('passes VerifyPayout its arguments in the order the compiler reads them', () => {
    // slot 2 is the recipient, slot 3 the amount; three DISTINCT identifiers.
    const calls = [
      ...TERMINAL_SRC.matchAll(/VerifyPayout\(\s*(\w+)\s*,\s*(\w+)\s*,\s*(\w+)\s*\)/g),
      ...INJECTOR_SRC.matchAll(/VerifyPayout\(\s*(\w+)\s*,\s*(\w+)\s*,\s*(\w+)\s*\)/g),
    ];
    expect(calls.length).toBeGreaterThan(0); // non-vacuity: at least one real scaffold call
    for (const [, source, recipient, amount] of calls) {
      expect(source).not.toBe(amount);
      expect(source).not.toBe(recipient);
      expect(recipient).not.toBe(amount);
    }
  });

  it('marks a compile error on the named line and tells why Compile is off', () => {
    expect(TERMINAL_SRC).toContain('data-testid="compile-error-jump"');
    expect(TERMINAL_SRC).toContain('Go to line');
    expect(TERMINAL_SRC).not.toContain('data-compile-line');
    expect(TERMINAL_SRC).toContain('role="alert"');
    expect(TERMINAL_SRC).toContain('aria-label="Clear the editor"');
    expect(TERMINAL_SRC).toContain('aria-describedby="compile-reason"');
  });

  it('states the declared-vs-enforced distinction beside the add-on toggle', () => {
    // The honesty rule for the injector: a directive is a DECLARATION in the
    // compiled metadata, never on-chain enforcement by itself. The proof half of this
    // sentence went with the ZK on 2026-09-07; the resolver half is what remains, and it
    // has to keep saying it, because a switch that writes a directive reads as a control.
    const compatibility=renderToStaticMarkup(<OraclePanel embedded source="" language="silverscript" />);
    expect(compatibility).toContain('compiled');
    expect(compatibility).toMatch(/On-chain enforcement comes only from the exact RedeemKind and redeem script you deploy/i);
  });
});
