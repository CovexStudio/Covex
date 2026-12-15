// grokbot3 UI Studio (owner t165u): Build step 2, the design spec, and the one renderer shared by
// the Build preview and /studio/s/<id>.
import { describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { readFileSync } from 'node:fs';
import counter from '../../lib/claim/__tests__/fixtures/compile-counter.json';
import {
  arrangeActions, claimSitePayload, defaultDesign, designVars, hasDesign, normalizeDesign, parseSiteConfig,
  saveStudioDesign, siteConfigOf, studioDesignFor,
} from '../../lib/siteDesign.js';
import { buildProgressState } from '../BuildProgress.jsx';
import { searchWithStep, stepFromSearch } from '../../lib/buildSteps.js';

vi.mock('../WalletContext', () => ({ useWallet: () => ({ address: '', signMessage: vi.fn() }) }));
const { default: DesignedSite } = await import('../../sites/DesignedSite.jsx');
const { default: UiStudio, initialConfig } = await import('../UiStudio.jsx');

const SRC = `pragma silverscript ^0.1.0;
contract Counter(int init_count, byte[32] init_owner) {
    int count = init_count;
    byte[32] owner = init_owner;
    entry bump(sig s, int step) {
        require(checkSig(s, pubkey(owner)));
        require(step >= 1 && step <= 10);
        validateOutputState(0, State { count: count + step, owner: owner });
    }
}`;
const ok = { result: { ...counter, language: 'silverscript', constructor_args: [{ kind: 'int', value: 0, data: 0 }, { kind: 'bytes', value: Array(32).fill(7) }] }, stale: false };
const html = (el) => renderToStaticMarkup(createElement(MemoryRouter, null, el));
const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
const memStore = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) }; };

describe('design spec', () => {
  it('keeps only known choices, checked colours, https links and plain text', () => {
    const d = normalizeDesign({
      eyebrow: 'Vault \u2014 one', footer: 'x'.repeat(500),
      links: [{ label: 'Docs', url: 'https://example.org/docs' }, { label: 'Bad', url: 'javascript:alert(1)' }, { label: 'Http', url: 'http://example.org' }],
      style: { preset: 'neon', accent: 'red; background:url(x)', surface: 'bordered', layout: 'split', font: 'serif', backdrop: 'deep', buttons: 'pill', extra: 1 },
      actions: { 'bump!': { label: 'Add one', primary: true, fields: { step: { label: 'Steps', help: 'From 1 to 10' } }, onclick: 'x' } },
      sections: [{ type: 'html', body: '<script>' }, { type: 'info', title: 'Rules', body: 'Plain words' }],
    });
    expect(d.eyebrow).toBe('Vault , one');
    expect(d.footer.length).toBe(240);
    expect(d.links).toEqual([{ label: 'Docs', url: 'https://example.org/docs' }]);
    expect(d.style).toEqual({ preset: 'obsidian', accent: '', surface: 'bordered', layout: 'split', font: 'serif', backdrop: 'deep', buttons: 'pill' });
    expect(d.actions.bump).toMatchObject({ label: 'Add one', primary: true, fields: { step: { label: 'Steps', help: 'From 1 to 10', placeholder: '' } } });
    expect(d.actions.bump.onclick).toBeUndefined();
    expect(d.sections.map((s) => s.type)).toEqual(['info', 'actions']);
  });
  it('fills defaults and always keeps an actions section', () => {
    const d = normalizeDesign(null);
    expect(d.sections.map((s) => s.type)).toEqual(['notice', 'stats', 'actions', 'steps', 'faq', 'info', 'source']);
    expect(d.sections.find((s) => s.type === 'actions')).toMatchObject({ on: true, title: '' });
    expect(d.sections.filter((s) => s.type !== 'actions').every((s) => s.on === false)).toBe(true);
    expect(JSON.stringify(d)).not.toMatch(/Connect your wallet|Pick an action|Live on chain|How it works|Obsidian|Mint Glass|Editorial Paper/);
    expect(hasDesign({})).toBe(false);
    expect(hasDesign({ design: d })).toBe(true);
  });
  it('turns a design into fixed CSS variables only', () => {
    const v = designVars(normalizeDesign({ style: { preset: 'paper', accent: '#123abc', buttons: 'square', font: 'mono' } }));
    expect(v['--ds-accent']).toBe('#123ABC');
    expect(v['--ds-btn-radius']).toBe('6px');
    expect(v['--ds-font']).toMatch(/monospace/);
    for (const val of Object.values(v)) expect(String(val)).not.toMatch(/[;{}<>]|url\(/);
  });
  it('orders actions: main first, then by order, hidden left out', () => {
    const acts = [{ name: 'a', label: 'A' }, { name: 'b', label: 'B' }, { name: 'c', label: 'C' }, { name: 'd', label: 'D', hidden: true }];
    const out = arrangeActions(acts, { actions: { c: { primary: true }, a: { order: 5 }, b: { hidden: true } } }).map((x) => x.a.name);
    expect(out).toEqual(['c', 'a']);
  });
  it('imports and exports the JSON spec, and refuses what is not a spec', () => {
    const c = siteConfigOf({ name: 'Jar', design: { style: { preset: 'gold' } } });
    const back = parseSiteConfig(JSON.stringify(c));
    expect(back).toEqual(c);
    expect(parseSiteConfig({ site: { name: 'Wrapped' } }).name).toBe('Wrapped');
    expect(() => parseSiteConfig('{nope')).toThrow('That is not valid JSON.');
    expect(() => parseSiteConfig('[1]')).toThrow('The spec must be a JSON object.');
  });
  it('builds the claim site body with older readers in mind', () => {
    const body = claimSitePayload({ name: 'Jar', design: { style: { preset: 'gold' }, actions: { bump: { label: 'Add', hidden: false }, reset: { hidden: true } } } }, { hidden_entries: ['bump'] });
    expect(body.theme).toBe('midnight');
    expect(body.accent).toBe('#F2B84B');
    expect(body.entry_labels).toEqual({ bump: 'Add' });
    expect(body.hidden_entries).toEqual(['reset']);
    expect(body.design.style.preset).toBe('gold');
    expect(JSON.stringify(body).length).toBeLessThan(32 * 1024);
  });
  it('finds the Build design for the claimed covenant only', () => {
    const st = memStore();
    saveStudioDesign({ config: siteConfigOf({ name: 'Mine' }), script_hex: 'abcd', source: SRC }, st);
    expect(studioDesignFor({ redeem_hex: 'ABCD' }, st).name).toBe('Mine');
    expect(studioDesignFor({ redeem_hex: 'ffff', source: SRC }, st).name).toBe('Mine');
    expect(studioDesignFor({ redeem_hex: 'ffff', source: 'other' }, st)).toBeNull();
  });
});

describe('DesignedSite', () => {
  const actions = [{ name: 'bump', label: 'Bump', who: 'Needs a signature', keyless: false, args: [] }, { name: 'drain', label: 'Drain', keyless: true, args: [] }];
  it('renders every customization as plain text, with no list markers or dashes', () => {
    const design = normalizeDesign({
      eyebrow: 'Community', footer: 'Made with care', links: [{ label: 'Docs', url: 'https://example.org' }],
      style: { preset: 'paper', layout: 'showcase', surface: 'bordered', font: 'serif', backdrop: 'deep', buttons: 'pill' },
      actions: { bump: { label: 'Add one', description: 'Moves the count up.', primary: true }, drain: { hidden: true } },
      sections: [{ type: 'notice', title: 'Heads up', body: '<img src=x onerror=alert(1)>' }, { type: 'stats', title: 'Now' }, { type: 'actions', title: 'Do it' }, { type: 'faq', title: 'Q', items: [{ title: 'Why?', body: 'Because.' }] }],
    });
    const out = html(createElement(DesignedSite, { site: { name: 'Counter', subtitle: 'Count up' }, design, actions, chips: [{ label: 'Locked', value: '0 KAS' }], renderActionBody: () => createElement('p', null, 'body') }));
    expect(out).toContain('data-layout="showcase"');
    expect(out).toContain('data-surface="bordered"');
    expect(out).toContain('data-font="serif"');
    expect(out).toContain('data-preset="paper"');
    expect(out).toContain('Community');
    expect(out).toContain('Add one');
    expect(out).toContain('Moves the count up.');
    expect(out).not.toContain('Drain');
    expect(out).toContain('Made with care');
    expect(out).toContain('rel="noopener noreferrer nofollow"');
    expect(out).not.toContain('<img');
    expect(out).toContain('&lt;img');
    expect(out).not.toMatch(/<ul|<li|[\u2013\u2014]|template/i);
  });
  it('split layout puts questions and the source panel in a side column', () => {
    const design = normalizeDesign({ style: { layout: 'split' }, sections: [{ type: 'actions' }, { type: 'faq', items: [{ title: 'A', body: 'B' }] }, { type: 'source' }] });
    const out = html(createElement(DesignedSite, { site: { name: 'X' }, design, actions, detailsNode: createElement('section', null, 'details here') }));
    expect(out).toMatch(/<aside class="ds-side">.*ds-faq.*details here/s);
  });
});

describe('UI Studio, Build step 2', () => {
  it('opens on a clean compile with controls, the live preview and the way on', () => {
    const out = html(createElement(UiStudio, { compiled: ok, source: SRC, onBack: () => {}, onNext: () => {} }));
    for (const id of ['ui-studio', 'ui-studio-controls', 'uis-tab-content', 'uis-tab-style', 'uis-tab-actions', 'uis-tab-sections', 'uis-tab-json', 'uis-viewport-desktop', 'uis-viewport-tablet', 'uis-viewport-mobile', 'uis-expand', 'ds-preview-site', 'ds-action-bump', 'ui-studio-next', 'ui-studio-back']) {
      expect(out, id).toContain(`data-testid="${id}"`);
    }
    expect(out).toContain('Design UI');
    expect(out).not.toMatch(/Step \d of \d/);
    expect(out).not.toMatch(/<ul|<li|[\u2013\u2014]|template/i);
    expect(out).not.toMatch(/Obsidian|Mint Glass|Editorial Paper|Midnight Gold|Slate Mono|uis-preset|Connect your wallet/);
  });
  it('asks for a compile first', () => {
    const out = html(createElement(UiStudio, { compiled: { result: null }, source: SRC, onBack: () => {} }));
    expect(out).toContain('Compile your covenant first.');
    expect(out).toContain('data-testid="ui-studio-back"');
  });
  it('starts from the covenant name and the default sections', () => {
    const c = initialConfig({ name: 'Counter' });
    expect(c.name).toBe('Counter');
    expect(c.design).toEqual(normalizeDesign(defaultDesign()));
  });
  it('is step 2 in the URL and in the progress line', () => {
    expect(stepFromSearch('?step=design')).toBe('design');
    expect(searchWithStep('?compiler=argent', 'design')).toBe('?compiler=argent&step=design');
    const s = buildProgressState({ source: SRC, compiled: ok, stage: 'design' });
    expect(s.active).toBe(2);
    expect(s.action).toMatchObject({ kind: 'stage', to: 'fund' });
  });
  it('Sandbox shows UI Studio as its own step and the claimed site uses the same renderer', () => {
    const sandbox = read('../../pages/Sandbox.jsx');
    expect(sandbox).toContain("buildStage === 'design'");
    expect(sandbox).toContain('<UiStudio');
    const claimed = read('../../sites/ClaimedSite.jsx');
    expect(claimed).toContain('hasDesign(claim.site)');
    expect(claimed).toContain('<DesignedSite');
    expect(claimed).toContain('studioDesignFor(claim)');
    expect(read('../UiStudio.jsx')).toContain("import DesignedSite from '../sites/DesignedSite.jsx'");
    expect(read('../UiStudio.jsx')).not.toMatch(/PRESETS\.map|uis-preset-|Obsidian|Mint Glass/);
    expect(claimed).not.toMatch(/site-theme-obsidian|Obsidian|Mint Glass|Editorial Paper/);
    for (const f of ['../UiStudio.jsx', '../../sites/DesignedSite.jsx', '../uiStudio.css', '../../sites/designedSite.css']) {
      expect(read(f), f).not.toMatch(/[\u2013\u2014]|::before|(?<![-\w])template(?![-\w])/i);
    }
  });
});
