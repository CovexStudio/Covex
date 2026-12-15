// buildTerminalStreamline.test.js (grokbot3 gb3build). The Build page after the streamline pass (owner pt162u,
// pt163u): one big terminal per compiler, Argent without a (Test) tag and with a plain warning, Ctrl or Cmd
// plus Enter in both editors, the lowered SilverScript behind a drawer, and none of the clutter returning.
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { ARGENT_EXAMPLES, ARGENT_WARNING_TEXT, ARGENT_WARNING_TITLE, COMPILERS } from '../../lib/argentStudio.js';
import { agentBrief } from '../../lib/agentBrief.js';

const SRC = path.resolve(__dirname, '../..');
const read = (f) => fs.readFileSync(path.join(SRC, f), 'utf8');
const sandbox = read('pages/Sandbox.jsx');
const terminal = read('components/SilverTerminal.jsx');
const argent = read('components/ArgentPanel.jsx');
const css = read('pages/buildTerminal.css');
const argentCss = read('components/argentTerminal.css');
const DASH = /[\u2013\u2014]/;

describe('Argent has no (Test) tag and one plain warning', () => {
  it('the switch reads SilverScript and Argent', () => {
    expect(COMPILERS.map((c) => c.label)).toEqual(['SilverScript', 'Argent']);
  });
  it('no (Test) label is left anywhere a person or an agent reads', () => {
    const files = [read('lib/argentStudio.js'), argent, sandbox, read('lib/agentBrief.js'), read('pages/Developers.jsx'), read('../public/llms.txt'), read('../public/agent-guide.json'), agentBrief()];
    for (const text of files) expect(text).not.toMatch(/\(Test\)/);
  });
  it('the banner is short, plain, and says it might not be finished', () => {
    expect(ARGENT_WARNING_TITLE).toBe('Argent is a test environment');
    expect(ARGENT_WARNING_TEXT).toMatch(/might not be fully finished yet/);
    expect(ARGENT_WARNING_TEXT).toMatch(/compile covenants/);
    expect(ARGENT_WARNING_TEXT).toMatch(/interface/);
    expect(ARGENT_WARNING_TEXT.length).toBeLessThan(260);
    expect(argent).toContain('data-testid="argent-test-warning"');
  });
  it('ships no starter code (CC-55, owner t220u)', () => {
    expect(ARGENT_EXAMPLES).toEqual([]);
  });
});

describe('both terminals are big and easy to use', () => {
  it('the editor height is tall on a laptop and scales up on a big screen', () => {
    expect(css).toContain('--term-h: clamp(26rem, 62dvh, 46rem)');
    expect(css).toContain('@media (min-width: 2400px) { .build-page { --term-h: clamp(34rem, 62dvh, 62rem); } }');
    expect(argentCss).toContain('height: var(--term-h, clamp(26rem, 62dvh, 46rem))');
  });
  it('the type is 14px or more with a roomy line height', () => {
    expect(css).toContain('font-size: 15px !important; line-height: 1.75 !important;');
    expect(argentCss).toMatch(/\.argent-editor \{[^}]*font-size: 15px; line-height: 1\.75;/);
    for (const m of (css + argentCss).matchAll(/\.(?:silver-code|argent-editor|argent-gutter)[^{]*\{[^}]*font-size: (\d+)px/g)) expect(Number(m[1])).toBeGreaterThanOrEqual(14);
  });
  it('the SilverScript editor takes the whole column, with values under it', () => {
    expect(terminal).toContain("lane === 'script' ? 'is-opcodes' : 'is-wide'");
    expect(css).toContain('.silver-stage { display: flex !important; flex-direction: column;');
  });
  it('Ctrl or Cmd plus Enter compiles in both editors', () => {
    expect(terminal).toMatch(/\(e\.ctrlKey \|\| e\.metaKey\) && e\.key === 'Enter'/);
    expect(argent).toMatch(/\(e\.ctrlKey \|\| e\.metaKey\) && e\.key === 'Enter'/);
    expect(argent).toContain('Ctrl or Cmd + Enter compiles.');
  });
  it('the Fund step keeps the terminal wide beside the deploy panel', () => {
    expect(css).toContain('.build-workspace[data-build-stage="fund"] { grid-template-columns: minmax(0, 1.15fr) minmax(360px, 520px) !important; }');
  });
  it('each bar has one Compile and clear controls, and no starter picker (CC-55)', () => {
    expect(terminal).toContain('data-testid="build-compile"');
    expect(terminal).toContain('data-testid="build-clear"');
    expect(terminal).toContain('barLead');
    expect(argent).toContain('data-testid="argent-compile"');
    expect(argent).toContain('data-testid="argent-clear"');
    expect(argent).not.toContain('StarterSelect');
    expect(argent).not.toContain('data-testid="argent-copy"');
    expect(argent).not.toContain('data-testid="argent-reset"');
  });
  it('the Argent editor is one clean surface with no line gutter (gb3fix t168u)', () => {
    expect(argent).not.toContain('data-testid="argent-editor-lines"');
  });
});

describe('one terminal at a time', () => {
  it('Argent mode shows the Argent editor and keeps the lowered SilverScript behind a drawer', () => {
    expect(sandbox).toContain('active={compilerMode === \'argent\'}');
    expect(sandbox).toContain('loweredMode={compilerMode === \'argent\'}');
    expect(terminal).toContain('data-testid="argent-lowered-toggle"');
    expect(terminal).toContain('View lowered SilverScript');
    expect(terminal).toContain('hidden={loweredMode && !drawerOpen}');
    expect(terminal).toContain('aria-expanded={drawerOpen}');
  });
  it('the silver terminal stays hidden until Argent has compiled', () => {
    expect(sandbox).toContain('hidden={compilerMode === \'argent\' && !argentLowered}');
  });
  it('the compiler switch sits in the page head and the ?compiler=argent link still works', () => {
    expect(sandbox).toContain('build-head-tools');
    expect(sandbox).toContain("get('compiler') === 'argent'");
    expect(sandbox).toContain('data-testid="studio-for-agents"');
  });
  it('multi actor picking and the cross actor warning remain', () => {
    expect(argent).toContain('data-testid="argent-actors"');
    expect(argent).toContain('data-testid={`argent-actor-${a.name}`}');
    expect(argent).toContain('data-testid="argent-needs-actor"');
  });
  it('Argent source compiles through the same endpoint as before', () => {
    expect(argent).toContain("apiUrl('/compile')");
    expect(argent).toContain('argentRequest(source)');
    expect(argent).toContain('autoCompile: !needsOtherActor(actor)');
  });
});

describe('the clutter is gone and the house rules hold', () => {
  it('no examples panel, no empty placeholder, no duplicate intro, no empty-state steps', () => {
    expect(sandbox).not.toContain('<StudioExamples');
    expect(sandbox).not.toContain('studio-pane-empty');
    expect(sandbox).not.toContain('build-intro');
    expect(sandbox).not.toContain('studio-eyebrow');
    expect(terminal).not.toContain('Nothing compiled yet');
    expect(terminal).not.toContain('cx-notes-empty');
  });
  it('the Add a rule fold is hidden on the Argent side', () => {
    expect(sandbox).toContain("hidden={compilerMode === 'argent'}");
  });
  it('the site preview chip has no status dot', () => {
    expect(read('components/BuildReviewPanel.jsx')).not.toContain('bld-dot');
  });
  it('the new files have no dashes, no bullets, no template wording, no decorative lines', () => {
    for (const text of [css, argentCss, argent, read('components/StarterSelect.jsx'), read('components/TerminalBar.jsx')]) {
      expect(text).not.toMatch(DASH);
      expect(text).not.toMatch(/\u2022/);
      expect(text.replace(/grid-template/g, '')).not.toMatch(/template/i);
      expect(text).not.toMatch(/::before|::after/);
      expect(text).not.toMatch(/list-style/);
    }
    for (const text of [ARGENT_WARNING_TEXT, ARGENT_WARNING_TITLE]) {
      expect(text).not.toMatch(DASH);
      expect(text).not.toMatch(/template/i);
    }
  });
});
