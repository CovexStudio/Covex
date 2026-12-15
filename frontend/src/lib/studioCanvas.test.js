import { beforeEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { CANVAS_PAGE_KEY, canvasLayoutFile, canvasLockRows, loadCanvasPage, readCanvasLayoutFile } from './studioCanvas.js';
import { saveScriptPage } from './covenantPage.js';
import { claimLockAddress } from './claimSite.js';

const canvasSrc = readFileSync(new URL('../pages/StudioCanvas.jsx', import.meta.url), 'utf8');

beforeEach(() => {
  const map = new Map();
  globalThis.localStorage = {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
    get length() { return map.size; },
    key: (index) => [...map.keys()][index] ?? null,
  };
});

describe('/studio empty canvas', () => {
  it('starts a new page with no content blocks', () => {
    const page = loadCanvasPage();
    expect(page.content).toEqual([]);
    expect(page.zones || {}).toEqual({});
  });

  it('keeps what the person placed on this device', () => {
    const mine = { root: { props: {} }, content: [{ type: 'Heading', props: { id: 'Heading-1', text: 'Mine' } }] };
    localStorage.setItem(CANVAS_PAGE_KEY, JSON.stringify(mine));
    expect(loadCanvasPage().content.map((block) => block.type)).toEqual(['Heading']);
  });

  it('writes a layout file with the page and lock ids, never a key, with no cap on locks', () => {
    const ids = Array.from({ length: 20 }, (_, i) => `${i}`.repeat(64).slice(0, 64));
    const file = canvasLayoutFile({ root: { props: {} }, content: [] }, ids);
    expect(file.schema).toBe('covex.studio.layout.v1');
    expect(file.locks).toHaveLength(20);
    expect(JSON.stringify(file)).not.toMatch(/private|mnemonic|seed/i);
  });

  it('reads saved locks only, with empty amounts', () => {
    const a = saveScriptPage({ source: 'contract A() { entry go(sig s) {} }', scriptHex: '51' });
    const b = saveScriptPage({ source: '#[covenant]\ncontract B() { entry keep() {} }', scriptHex: '61' });
    const rows = canvasLockRows([a.id, b.id, 'f'.repeat(64)]);
    expect(rows).toHaveLength(2);
    expect(rows[0].address).toBe(claimLockAddress('51'));
    expect(rows[0].entries).toEqual([{ name: 'go', args: [{ name: 's', type: 'sig' }] }]);
    expect(rows[1].address).toBe('');
    expect(rows.every((row) => row.amount_kas === null)).toBe(true);
  });

  it('offers no template, recipe, look, or spend control', () => {
    for (const word of ['buildStudioRecipe', 'STUDIO_PAGE_LOOKS', 'BG_PRESETS', 'signMessage', 'Sign and spend', 'sendKas']) {
      expect(canvasSrc).not.toContain(word);
    }
    expect(canvasSrc).toContain('Copy page');
    expect(canvasSrc).toContain('Each button prepares a wallet request the visitor approves in your wallet.');
  });
});

describe('opening a layout file on /studio', () => {
  const tx = 'ab'.repeat(32);
  const known = ['Heading', 'Stack', 'Text'];
  it('reads back what Copy page wrote', () => {
    const page = { content: [{ type: 'Heading', props: { id: 'h1', text: 'Mine' } }], root: { props: { typeScale: 'large' } } };
    const read = readCanvasLayoutFile(JSON.stringify(canvasLayoutFile(page, [tx])), known);
    expect(read.error).toBeUndefined();
    expect(read.page.content).toEqual([{ type: 'Heading', props: { id: 'h1', text: 'Mine' } }]);
    expect(read.page.root.props.typeScale).toBe('large');
    expect(read.locks).toEqual([tx]);
    expect(read.dropped).toBe(0);
  });
  it('refuses a file that is not a layout file', () => {
    expect(readCanvasLayoutFile('not json', known).error).toMatch(/not a Covex layout file/);
    expect(readCanvasLayoutFile(JSON.stringify({ schema: 'other', page: { content: [] } }), known).error).toMatch(/not a Covex layout file/);
  });
  it('drops block types that are not Studio blocks and keeps every lock id, with no cap', () => {
    const ids = Array.from({ length: 20 }, (_, i) => String(i).padStart(2, '0').repeat(32));
    const file = { schema: 'covex.studio.layout.v1', page: { content: [{ type: 'Script', props: {} }, { type: 'Text', props: { text: 'x' } }] }, locks: [...ids, 'bad'] };
    const read = readCanvasLayoutFile(file, known);
    expect(read.page.content.map((b) => b.type)).toEqual(['Text']);
    expect(read.dropped).toBe(1);
    expect(read.locks).toHaveLength(20);
  });
  it('lets the person try the page, where clicks reach the blocks and nothing is sent', () => {
    expect(canvasSrc).toContain("previewMode: mode === 'interactive' ? 'edit' : 'interactive'");
    expect(canvasSrc).toContain('Try the page');
    expect(canvasSrc).toContain('Nothing is signed or sent.');
  });
  it('has an Open layout file control beside Copy page', () => {
    expect(canvasSrc).toContain('Open layout file');
    expect(canvasSrc).toContain('readCanvasLayoutFile(text');
  });
});
