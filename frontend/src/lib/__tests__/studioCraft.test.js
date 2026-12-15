import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { STUDIO_EXAMPLES, WALLET_VALUE, exampleValues, fillWalletSlots } from '../studioExamples.js';
import { FIXTURE_EXAMPLES } from './fixtures/studioExamples.fixture.js';
import { parseContractSignature, buildConstructorArgs } from '../silverContract.js';
import { formatCompileError, compileErrorSummary } from '../compileErrors.js';
import { AGENT_STEPS, AGENT_RULES, agentBrief } from '../agentBrief.js';

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (rel) => readFileSync(resolve(SRC, rel), 'utf8');
const DASH = /[\u2013\u2014]/;
const KEY = '79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798';

describe('starter examples', () => {
  it('Build ships no starter code (owner t220u)', () => {
    expect(STUDIO_EXAMPLES).toEqual([]);
  });
  it('the value helpers work on real sources, none called a template', () => {
    for (const e of FIXTURE_EXAMPLES) {
      expect(`${e.label} ${e.note} ${e.source}`).not.toMatch(/template/i);
      expect(`${e.label} ${e.note}`).not.toMatch(DASH);
      expect(e.source.startsWith('pragma silverscript')).toBe(true);
    }
  });
  it('every constructor parameter has a default value and all of them encode', () => {
    for (const e of FIXTURE_EXAMPLES) {
      const sig = parseContractSignature(e.source);
      expect(sig.params.length).toBeGreaterThan(0);
      expect(Object.keys(e.values).sort()).toEqual(sig.params.map((p) => p.name).sort());
      const built = buildConstructorArgs(sig.params, exampleValues(e, KEY), 'portable');
      expect(built.errors).toBeUndefined();
      expect(built.args).toHaveLength(sig.params.length);
    }
  });
  it('a wallet key fills the blank slots and never overwrites typed values', () => {
    const ex = FIXTURE_EXAMPLES[1];
    expect(exampleValues(ex, '')).toEqual({ init_count: '0', init_owner: '' });
    expect(exampleValues(ex, KEY).init_owner).toBe(KEY);
    expect(fillWalletSlots(ex, { init_count: '3', init_owner: '' }, KEY)).toEqual({ init_count: '3', init_owner: KEY });
    const typed = { init_count: '3', init_owner: 'ab' };
    expect(fillWalletSlots(ex, typed, KEY)).toBe(typed);
    expect(WALLET_VALUE).toBe('@wallet');
  });
  it('matches the sources proven on mainnet', () => {
    expect(FIXTURE_EXAMPLES[0].source).toContain('require(tx.daa >= 1000000);');
    expect(FIXTURE_EXAMPLES[1].source).toContain('validateOutputState(0, State { count: count + step, owner: owner });');
    expect(FIXTURE_EXAMPLES[2].source).toContain('byte[36] pay_spk = new ScriptPubKeyP2PK(payee);');
  });
});

describe('compile error formatter', () => {
  const parse = 'compile error: parse error:  --> 5:27\n  |\n5 |         require(tx.daa >= );\n  |                           ^---\n  |\n  = error: expected unary\n    note: expected one of tokens: `!`, `(`';
  it('reads line, column and a plain sentence from a parse error', () => {
    const f = formatCompileError(parse);
    expect(f).toMatchObject({ kind: 'parse', line: 5, column: 27, message: 'An expression is missing here.' });
    expect(f.raw).toContain('expected one of tokens');
    expect(compileErrorSummary(parse)).toBe('Line 5, column 27: An expression is missing here.');
  });
  it('turns a help line into a hint', () => {
    const f = formatCompileError('compile error: parse error:  --> 5:23\n  = error: parsing error occurred.\n    help: statements must end with \';\'');
    expect(f.hint).toBe("Statements must end with ';'.");
  });
  it('explains an unknown name and a missing constructor value', () => {
    expect(formatCompileError("compile error: unsupported feature: checkSig() argument 'publicKey' expects pubkey, got unknown").message).toMatch(/checkSig\(\) needs a pubkey/);
    expect(formatCompileError('this contract declares 2 constructor parameter(s) but 0 were supplied.').message).toBe('The contract takes 2 constructor values, 0 given.');
  });
  it('never returns an empty message or a dash', () => {
    for (const raw of ['', 'boom', 'compile error: something odd']) {
      const f = formatCompileError(raw);
      expect(f.message.length).toBeGreaterThan(0);
      expect(f.message).not.toMatch(DASH);
    }
  });
});

describe('agent files', () => {
  const llms = readFileSync(resolve(SRC, '..', 'public', 'llms.txt'), 'utf8');
  const guide = JSON.parse(readFileSync(resolve(SRC, '..', 'public', 'agent-guide.json'), 'utf8'));
  it('agent-guide.json lists the same five steps as the page and the brief', () => {
    expect(guide.lifecycle.map((s) => s.id)).toEqual(AGENT_STEPS.map((s) => s.id));
    expect(new Set(guide.lifecycle.map((s) => s.id)).size).toBe(5);
    expect(guide.base_url).toBe('https://covex.studio/api');
  });
  it('every step path is in llms.txt and in the guide', () => {
    const guideText = JSON.stringify(guide);
    for (const s of AGENT_STEPS) {
      // A WEB step happens on the site itself (Studio is the only publish path), so it is a page URL.
      const path = s.method === 'WEB' ? `https://covex.studio${s.path}` : `/api${s.path}`;
      expect(llms).toContain(path);
      expect(guideText).toContain(path);
    }
    for (const word of ['check_only', 'constructor_args', 'covenant_id', 'latest_script_hex', '/api/claims/by-cid/<covenant_id>/advance']) {
      expect(llms).toContain(word);
      expect(JSON.stringify(guide)).toContain(word);
    }
    // Events reach Covex only through Studio (owner rule), so no file documents an API publish.
    for (const gone of ['/api/claim/site-digest', 'POST /api/claim/site/']) {
      expect(llms).not.toContain(gone);
      expect(JSON.stringify(guide)).not.toContain(gone);
    }
  });
  it('states the rules agents hit, in both files and in the brief', () => {
    for (const text of [llms, JSON.stringify(guide), agentBrief()]) {
      expect(text).toMatch(/36 bytes/);
      expect(text).toMatch(/lockTime/);
      expect(text).toMatch(/check_only/);
    }
    expect(AGENT_RULES.length).toBeGreaterThanOrEqual(5);
  });
  it('has no dashes, no template wording and no secrets', () => {
    for (const text of [llms, JSON.stringify(guide), agentBrief()]) {
      expect(text).not.toMatch(DASH);
      expect(text).not.toMatch(/template/i);
      expect(text).not.toMatch(/BEGIN [A-Z ]*PRIVATE KEY|mnemonic:|xprv/i);
    }
    expect(llms).toContain('Only covenants that users publish appear on Covex.');
    expect(llms).toContain('/agents.md');
  });
});

describe('hooks for browser agents', () => {
  const has = (file, ...needles) => { const t = read(file); for (const n of needles) expect(t, `${file} ${n}`).toContain(n); };
  it('Build controls', () => {
    has('pages/Sandbox.jsx', 'studio-for-agents', 'data-testid="build-pane"');
    has('components/StarterSelect.jsx', 'data-testid={testid}', 'role="group"');
    has('components/StudioExamples.jsx', 'data-testid="studio-examples"', 'data-testid={`studio-example-${ex.id}`}', 'aria-label={`Load example: ${ex.label}`}');
    has('components/SilverTerminal.jsx', 'data-testid="build-editor-input"', 'aria-label="Covenant source"', 'data-testid="build-compile"', 'data-testid={`ctor-${param.name}`}', 'data-testid="compiler-output"', 'data-testid="compile-error"');
    has('components/BuildReviewPanel.jsx', 'data-testid="build-review-panel"', 'data-testid="build-review-continue"');
    has('components/BuildCustomFund.jsx', 'data-testid="build-fund-check"', 'data-testid="build-fund-send"', 'data-testid="build-fund-amount"');
  });
  it('claimed site controls', () => {
    has('sites/ClaimedSite.jsx', 'data-testid={`call-${a.name}`}', 'data-testid={`call-arg-${p.name}`}', 'data-testid="site-publish"', 'data-testid="site-name"', 'data-testid="site-subtitle"');
    has('sites/ClaimCallPanel.jsx', 'data-testid="call-check"', 'data-testid="call-send"');
  });
  it('Developers has the brief button and both links', () => {
    has('pages/Developers.jsx', 'data-testid="copy-agent-brief"', 'data-testid="link-llms"', 'data-testid="link-agent-guide"', 'Copy agent brief');
  });
});

describe('copy standard on the pages touched', () => {
  it('no dashes or the word template in the new surfaces', () => {
    for (const f of ['components/StudioExamples.jsx', 'lib/studioExamples.js', 'lib/compileErrors.js', 'lib/agentBrief.js', 'components/BuildCompileReview.jsx']) {
      const t = read(f).replace(/\/\/[^\n]*/g, '');
      expect(t, f).not.toMatch(DASH);
      expect(t, f).not.toMatch(/template/i);
    }
  });
  it('the Examples row is not labelled Templates', () => {
    expect(read('components/StudioExamples.jsx')).toContain('<h2 className="studio-examples-title">Examples</h2>');
  });
});
