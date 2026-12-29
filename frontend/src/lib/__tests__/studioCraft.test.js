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
  it('Build ships no starter code', () => {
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

describe('build path', () => {
  it('keeps test, funding and publication separate and identifies the only covenant preflight route', () => {
    const paths = AGENT_STEPS.map(({ method, path }) => method + ' ' + path);
    expect(paths).toEqual(['POST /compile', 'POST /covenant/exec', 'WEB /build', 'WEB /studio', 'GET /platform/projects/{project_id}', 'POST /covenant/broadcast']);
    expect(AGENT_STEPS[1].text).toContain('omit node_url and outpoint_hex');
    expect(AGENT_STEPS[3].text).toContain('after the node accepts funding');
    expect(AGENT_STEPS[5].text).toContain('check_only to true');
    expect(agentBrief()).toContain('Never use /broadcast for testing');
  });
  it('the brief names the steps and the rules', () => {
    const text = agentBrief();
    for (const s of AGENT_STEPS) expect(text).toContain(s.path);
    expect(AGENT_RULES.length).toBeGreaterThanOrEqual(5);
    expect(text).toMatch(/36 bytes/);
    expect(text).toMatch(/lockTime/);
    expect(text).toMatch(/check_only/);
    expect(text).not.toMatch(DASH);
    expect(text).not.toMatch(/template/i);
    expect(text).not.toMatch(/BEGIN [A-Z ]*PRIVATE KEY|mnemonic:|xprv/i);
  });
  it('distinguishes local editing, the Build source copy and verified publication', () => {
    const text = agentBrief();
    expect(text).toMatch(/draft[\s\S]{0,80}without (a wallet or )?funding/i);
    expect(text).toMatch(/static preview/i);
    expect(text).toMatch(/only (?:the )?source[\s\S]{0,40}Build/);
    expect(text).toMatch(/verify the funding output/i);
    expect(text).not.toMatch(/Studio opens after the node|After funding, (design|create) /);
  });
  it('the public tree does not ship agent prompt files', () => {
    expect(() => readFileSync(resolve(SRC, '..', 'public', 'llms.txt'), 'utf8')).toThrow();
    expect(() => readFileSync(resolve(SRC, '..', 'public', 'agents.md'), 'utf8')).toThrow();
    expect(() => readFileSync(resolve(SRC, '..', 'public', 'agent-guide.json'), 'utf8')).toThrow();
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
  it('Developers shows the build path', () => {
    has('pages/Developers.jsx', 'data-testid="developers-agents"', 'How a covenant is built');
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
