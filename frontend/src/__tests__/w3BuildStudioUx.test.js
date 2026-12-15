// W3 (owner t39u): Build and Studio state lives in the address, the Build checklist
// says where a person stands, and /studio opens a covenant by pasted id.
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { BUILD_STEP_IDS, buildChecklist, searchWithStep, stepFromSearch } from '../lib/buildSteps.js';
import { creatorStudioRows, parseCovenantRef, shortCovenantId, studioPathFor } from '../lib/studioOpen.js';
import { STUDIO_PANELS, labelStudioChrome, panelFromSearch, searchWithPanel } from '../lib/studioA11y.js';

const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
const TX = '2b20f536627a7554be076f6bc81705fdfa8e61a4d0e5c708577be6a3e4b5ed22';

describe('Build step in the URL', () => {
  it('reads the step and its plain aliases', () => {
    expect(BUILD_STEP_IDS).toEqual(['script', 'rules', 'design', 'fund']);
    expect(stepFromSearch('?step=design')).toBe('design');
    expect(stepFromSearch('?step=ui')).toBe('design');
    expect(stepFromSearch('')).toBe('script');
    expect(stepFromSearch('?step=rules')).toBe('rules');
    expect(stepFromSearch('?step=fund')).toBe('fund');
    expect(stepFromSearch('?step=deploy')).toBe('fund');
    expect(stepFromSearch('?step=compile')).toBe('script');
    expect(stepFromSearch('?step=nonsense')).toBe('script');
    expect(stepFromSearch('?kind=p2pk')).toBe('fund');
  });
  it('writes the step and keeps the other params', () => {
    expect(searchWithStep('', 'fund')).toBe('?step=fund');
    expect(searchWithStep('?step=fund', 'script')).toBe('');
    expect(searchWithStep('?rule=oracle&step=rules', 'fund')).toBe('?rule=oracle&step=fund');
    expect(searchWithStep('?s=abc', 'rules')).toBe('?s=abc&step=rules');
  });
  it('Sandbox reads and writes ?step and marks each step for tests', () => {
    const src = read('../pages/Sandbox.jsx');
    expect(src).toContain('stepFromSearch(location.search)');
    expect(src).toContain('searchWithStep(window.location.search, buildStage)');
    expect(read('../components/BuildProgress.jsx')).toContain('data-testid={testStage ? `build-step-${testStage}` : undefined}');
    expect(src).toContain('<BuildProgress argent={compilerMode === \'argent\'} source={code} compiled={compiled}');
  });
  it('Clear can be undone, and the editor and Compile carry test ids', () => {
    const t = read('../components/SilverTerminal.jsx');
    expect(t).toContain('if (code.trim()) setClearedSource(code);');
    expect(t).toContain('data-testid="build-undo-clear"');
    expect(t).toContain('Undo clear');
    expect(t).toContain('data-testid="build-compile"');
    expect(t).toContain('data-testid="build-editor-input"');
  });
  it('/build opens Build with the same query', () => {
    const app = read('../App.jsx');
    expect(app).toContain('<Route path="/build" element={<BuildAlias />} />');
    const alias = read('../components/BuildAlias.jsx');
    expect(alias).toContain("pathname: '/sandbox', search, hash");
    const shell = read('../../public/build/index.html');
    expect(shell).toContain('<script src="/build-redirect.js"></script>');
    expect(shell).not.toMatch(/<script>[^<]/);
    expect(shell).not.toContain('<style>');
    expect(read('../../public/build-redirect.js')).toContain("location.replace('/sandbox' + location.search + location.hash)");
  });
});

describe('Build checklist', () => {
  it('starts at write, then compile', () => {
    const empty = buildChecklist({ source: '', compiled: null });
    expect(empty.map((i) => i.id)).toEqual(['write', 'compile', 'review', 'fund', 'publish']);
    expect(empty[0].state).toBe('next');
    const wrote = buildChecklist({ source: 'contract X() {}', compiled: null });
    expect(wrote[0].state).toBe('done');
    expect(wrote[1].state).toBe('next');
    expect(wrote[3].detail).toContain('after a clean compile');
  });
  it('shows size and entries after a compile, and Review and preview is next', () => {
    const compiled = { result: { success: true, bytecode_len: 31, entries: [{ name: 'spend' }] }, stale: false };
    const list = buildChecklist({ source: 'x', compiled });
    expect(list[1].state).toBe('done');
    expect(list[2].detail).toContain('31 bytes, 1 entry');
    expect(list[2].state).toBe('next');
    expect(list[3].state).toBe('todo');
  });
  it('flags a stale or refused compile with the fix', () => {
    const stale = buildChecklist({ source: 'x', compiled: { result: { success: true }, stale: true } });
    expect(stale[1].state).toBe('attention');
    expect(stale[1].detail).toContain('Press Compile again');
    const refused = buildChecklist({ source: 'x', compiled: { result: { success: false }, stale: false } });
    expect(refused[1].state).toBe('attention');
    expect(refused[1].detail).toContain('under the editor');
  });
});

describe('Studio ways in', () => {
  it('parses a pasted id, outpoint or page link', () => {
    expect(parseCovenantRef(TX)).toBe(`${TX}:0`);
    expect(parseCovenantRef(`${TX}:1`)).toBe(`${TX}:1`);
    expect(parseCovenantRef(`https://covex.studio/covenant/${TX}%3A0`)).toBe(`${TX}:0`);
    expect(parseCovenantRef(`  ${TX.toUpperCase()}  `)).toBe(`${TX}:0`);
    expect(parseCovenantRef('kaspa:qr...')).toBe('');
    expect(studioPathFor(TX)).toBe(`/covenant/${TX}:0/studio`);
    expect(studioPathFor('nope')).toBe('');
    expect(shortCovenantId(`${TX}:0`)).toBe('2b20f536...ed22:0');
  });
  it('lists the wallet covenants that are not spent', () => {
    const rows = creatorStudioRows({ covenants: [
      { tx_id: `${TX}:0`, current_balance_kas: 1, funding_state: 'funded', category: 'P2SH', has_custom_ui: false },
      { tx_id: 'a'.repeat(64), current_balance_kas: 0, funding_state: 'spent' },
      { tx_id: 'bad' },
    ] });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: `${TX}:0`, amount: 1, hasPage: false });
  });
  it('keeps every funded row the list request can return', () => {
    const many = Array.from({ length: 20 }, (_, i) => ({
      tx_id: `${i.toString(16).padStart(64, '0')}:0`,
      current_balance_kas: 1,
      funding_state: 'funded',
    }));
    expect(creatorStudioRows({ covenants: many })).toHaveLength(20);
    expect(creatorStudioRows({ covenants: many }, 8)).toHaveLength(8);
  });
  it('StudioCanvas sends /studio with nothing open to the gate with every way in', () => {
    const canvas = read('../pages/StudioCanvas.jsx');
    expect(canvas).toContain('<StudioOpenGate lastLockId={lastLockId} />');
    const gate = read('../components/StudioOpenGate.jsx');
    expect(gate).toContain('data-testid="studio-open-id"');
    expect(gate).toContain('data-testid="studio-mine-list"');
    expect(gate).toContain('That is not a covenant id.');
  });
});

describe('Studio panel in the URL and names for library controls', () => {
  it('reads and writes ?panel', () => {
    expect(STUDIO_PANELS).toContain('preview');
    expect(panelFromSearch('?panel=preview')).toBe('preview');
    expect(panelFromSearch('?panel=evil')).toBe(null);
    expect(searchWithPanel('?fresh=1', 'locks')).toBe('?fresh=1&panel=locks');
    expect(searchWithPanel('?panel=locks', null)).toBe('');
  });
  it('names the zoom select and leaves named controls alone', () => {
    const made = [];
    const el = (tag, cls, attrs = {}) => {
      const a = { ...attrs };
      const node = { tagName: tag, className: cls, labels: [], getAttribute: (k) => a[k] ?? null, setAttribute: (k, v) => { a[k] = v; made.push([cls, v]); } };
      return node;
    };
    const zoom = el('SELECT', '_ViewportControls-zoomSelect_1a2b');
    const named = el('SELECT', '_ViewportControls-zoomSelect_x', { 'aria-label': 'Zoom' });
    const other = el('SELECT', 'mine');
    const root = { querySelectorAll: () => [zoom, named, other] };
    expect(labelStudioChrome(root)).toBe(1);
    expect(zoom.getAttribute('aria-label')).toBe('Preview zoom');
    expect(named.getAttribute('aria-label')).toBe('Zoom');
    expect(other.getAttribute('aria-label')).toBe(null);
  });
  it('Studio toolbar carries stable test ids, the panel deep link and the side-by-side preview', () => {
    const src = read('../pages/CovenantStudio.jsx');
    for (const id of ['studio-locks', 'studio-blocks', 'studio-preview', 'studio-copy-page', 'studio-more', 'studio-publish', 'studio-preview-split']) {
      expect(src).toContain(`data-testid="${id}"`);
    }
    expect(src).toContain('panelFromSearch(');
    expect(src).toContain('<StudioSideBySide render=');
    const sbs = read('../components/StudioSideBySide.jsx');
    expect(sbs).toContain('width={390}');
    expect(sbs).toContain('width={1440}');
  });
});

describe('agent guide', () => {
  it('serves /agents.md and links it from /llms.txt, with no secrets and site copy rules kept', () => {
    const guide = read('../../public/agents.md');
    const llms = read('../../public/llms.txt');
    expect(llms).toContain('/agents.md');
    for (const s of ['/sandbox?step=fund', '/covenant/<id>/studio?panel=preview', 'POST https://covex.studio/api/compile', 'covex.page.signPskt', 'covex.page.signMessage', 'covex.page.disconnect', 'getPublicKey', 'getBalance', 'sendKaspa']) {
      expect(guide).toContain(s);
    }
    expect(guide).not.toMatch(/[\u2013\u2014]/);
    expect(guide).not.toMatch(/\b(bet|wager|odds|jackpot|gamble|casino|lottery|pot|stake|parimutuel)\b/i);
    expect(guide).not.toMatch(/BEGIN [A-Z ]*PRIVATE KEY|mnemonic:|xprv/i);
  });
});
