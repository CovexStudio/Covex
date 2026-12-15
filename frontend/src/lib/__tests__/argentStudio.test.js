// argentStudio.test.js (grokbot3 gb3argent). The Argent test terminal: request, answer reading, starters,
// warning copy, hooks for agents, and the agent files.
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  ARGENT_EXAMPLES,
  ARGENT_WARNING_TEXT,
  ARGENT_WARNING_TITLE,
  COMPILERS,
  argentRequest,
  needsOtherActor,
  readArgentAnswer,
  terminalExample,
  valuesForActor,
} from '../argentStudio.js';
import { FIXTURE_ARGENT } from './fixtures/argentExamples.fixture.js';
import { agentBrief } from '../agentBrief.js';

const SRC = resolve(__dirname, '..', '..');
const read = (f) => readFileSync(resolve(SRC, f), 'utf8');
const DASH = /[\u2013\u2014]/;

const answer = {
  success: true,
  compiled: false,
  argent: {
    app: 'CounterApp',
    selected_actor: 'Counter',
    actors: [
      { name: 'Counter', entries: ['bump'], constructor_params: [{ type: 'int', name: 'init_count' }, { type: 'byte[32]', name: 'init_owner' }], silverscript_source: 'contract Counter(int init_count, byte[32] init_owner) {}' },
      { name: 'Ticket', entries: ['redeem'], constructor_params: [{ type: 'byte[32]', name: 'gen__init_ticket_template' }], silverscript_source: 'contract Ticket(byte[32] gen__init_ticket_template) {}' },
    ],
  },
};

describe('argent request and answer', () => {
  it('asks the server for the argent compiler', () => {
    expect(argentRequest('app', 'Counter')).toEqual({ compiler: 'argent', source: 'app', actor: 'Counter' });
    expect(argentRequest('app')).toEqual({ compiler: 'argent', source: 'app' });
    expect(argentRequest('app', '', [{ kind: 'int', value: 1, data: 1 }]).constructor_args).toHaveLength(1);
  });
  it('reads the selected actor and its generated SilverScript', () => {
    const r = readArgentAnswer(200, answer);
    expect(r.ok).toBe(true);
    expect(r.selected.name).toBe('Counter');
    expect(r.silverscript).toContain('contract Counter');
    expect(r.actors).toHaveLength(2);
    expect(r.app).toBe('CounterApp');
  });
  it('turns a failure into a message and the compiler text', () => {
    const r = readArgentAnswer(400, { success: false, error: 'compilation failed', compiler_message: 'argentc: <source>/app.ag:2:51: expected expression' });
    expect(r.ok).toBe(false);
    expect(r.diagnostic).toContain('2:51');
    expect(readArgentAnswer(0, null).ok).toBe(false);
    expect(readArgentAnswer(429, {}).error).toMatch(/rate limiting/);
  });
  it('flags an actor that needs another actor hash', () => {
    expect(needsOtherActor(answer.argent.actors[0])).toBe(false);
    expect(needsOtherActor(answer.argent.actors[1])).toBe(true);
    expect(needsOtherActor(null)).toBe(false);
  });
  it('fills only the constructor values the actor declares', () => {
    const ex = FIXTURE_ARGENT.find((e) => e.id === 'argent-counter');
    expect(valuesForActor(ex, answer.argent.actors[0])).toEqual({ init_count: '0', init_owner: '@wallet' });
    expect(valuesForActor(ex, answer.argent.actors[1])).toEqual({});
    const t = terminalExample(ex, answer.argent.actors[0]);
    expect(t.source).toContain('contract Counter');
    expect(t.values.init_owner).toBe('@wallet');
  });
});

describe('argent starters and copy', () => {
  it('ships no starter code (owner t220u)', () => {
    expect(ARGENT_EXAMPLES).toEqual([]);
  });
  it('the fixture sources have an app block and no premade page wording', () => {
    expect(FIXTURE_ARGENT).toHaveLength(3);
    for (const e of FIXTURE_ARGENT) {
      expect(e.source).toMatch(/\bactor\s+\w+\s+owns\b/);
      expect(e.source).toMatch(/\bapp\s+\w+\s*\{/);
      expect(e.source).not.toMatch(/import\s*"\./);
      expect(Object.keys(e.values).length).toBeGreaterThan(0);
    }
  });
  it('the warning says test environment, might not be finished, and what you can do', () => {
    expect(ARGENT_WARNING_TITLE).toMatch(/test environment/i);
    expect(ARGENT_WARNING_TEXT).toMatch(/might not be fully finished yet/i);
    expect(ARGENT_WARNING_TEXT).toMatch(/compile/i);
    expect(ARGENT_WARNING_TEXT).toMatch(/interface/i);
  });
  it('names both compilers', () => {
    expect(COMPILERS.map((c) => c.label)).toEqual(['SilverScript', 'Argent']);
    expect(COMPILERS.map((c) => c.testid)).toEqual(['compiler-silverscript', 'compiler-argent']);
  });
  it('keeps the rules: no dashes, no template wording, no bullets in the new files', () => {
    for (const f of ['lib/argentStudio.js', 'components/ArgentPanel.jsx', 'components/argentTerminal.css']) {
      const t = read(f);
      expect(t, f).not.toMatch(DASH);
      if (!f.endsWith('.css')) expect(t.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, ''), f).not.toMatch(/template/i);
    }
    const css = read('components/argentTerminal.css');
    expect(css).not.toMatch(/list-style|content:\s*['"]/);
  });
});

describe('hooks and agent documents', () => {
  it('has stable hooks', () => {
    const panel = read('components/ArgentPanel.jsx');
    for (const hook of ['data-testid="argent-test-warning"', 'data-testid="argent-terminal"', 'data-testid="argent-editor"', 'data-testid="argent-compile"', 'data-testid="compiler-toggle"', 'data-testid={c.testid}', 'aria-label="Argent source"']) {
      expect(panel).toContain(hook);
    }
    const sandbox = read('pages/Sandbox.jsx');
    expect(sandbox).toContain('CompilerToggle');
    expect(sandbox).toContain('ArgentPanel');
    expect(read('components/SilverTerminal.jsx')).toContain('autoCompileKey');
  });
  it('llms.txt, the guide, the brief and Developers all describe the Argent compiler', () => {
    const llms = read('../public/llms.txt');
    const guide = JSON.parse(read('../public/agent-guide.json'));
    expect(llms).toContain('"compiler":"argent"');
    expect(llms).toMatch(/test\s+environment/);
    expect(llms).toMatch(/might not be fully finished yet/);
    expect(guide.experimental_compilers.argent.request.compiler).toBe('argent');
    expect(guide.experimental_compilers.argent.status).toMatch(/test environment/);
    expect(agentBrief()).toContain('"compiler":"argent"');
    expect(read('pages/Developers.jsx')).toContain('data-testid="developers-argent-note"');
    for (const text of [llms, JSON.stringify(guide), agentBrief()]) {
      expect(text).not.toMatch(DASH);
      expect(text).not.toMatch(/template/i);
    }
  });
});
