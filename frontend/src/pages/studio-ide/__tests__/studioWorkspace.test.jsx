import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { existsSync, readFileSync } from 'node:fs';
import { shellOf, canvasWasOpen, rememberCanvasOpen, DESIGN_TABS, DESIGN_OF, COVENANT_TABS, RAIL, railOn, MODES, modeOf } from '../studioWorkspace.js';
import { hexHsv, hsvHex, hslHex, ratio, contrastLevels, nearestPassing, paletteOf, putSection, readSection, OPEN_FONTS, defaultRoles, typeScale, typeCssFor, writeBoard, boardOf, addShape, layoutCss, spacingCss, outsideSafe, bindCover, addPageBinding, COVER_MARK } from '../designInspector.js';
import { fileGroups, langOf } from '../ideCraft.js';
import { fileIcon } from '../ideFiles.js';
import { readCanvas } from '../ideCanvas.js';
import DesignInspector from '../DesignInspector.jsx';
import CoverCard from '../CoverCard.jsx';

const src = (f) => readFileSync(new URL('../' + f, import.meta.url), 'utf8');
const store = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v), removeItem: (k) => m.delete(k) }; };
const apply = (files, r) => ({ ...files, ...Object.fromEntries(r.changes.map(([p, text]) => [p, { text }])) });
const page = { 'index.html': { text: '<body><h1>Hello</h1></body>' }, 'style.css': { text: ':root { --accent: #ff0000; }\n.mine { color: red; }\n' } };

describe('Studio workspace layout', () => {
  it('picks a shell for each width', () => {
    expect([320, 599, 600, 768, 900, 1179, 1180, 1440].map(shellOf)).toEqual(['phone', 'phone', 'tablet', 'tablet', 'compact', 'compact', 'desktop', 'desktop']);
  });
  it('opens on code unless the canvas was left open for that covenant', () => {
    const s = store();
    expect(canvasWasOpen('a', s)).toBe(false);
    rememberCanvasOpen('a', true, s);
    expect(canvasWasOpen('a', s)).toBe(true);
    expect(canvasWasOpen('b', s)).toBe(false);
    rememberCanvasOpen('a', false, s);
    expect(canvasWasOpen('a', s)).toBe(false);
    expect(src('StudioIDE.jsx')).toContain('useState(() => editable && canvasWasOpen(cid))');
  });
  it('reaches every tool from the grouped rail', () => {
    const ide = src('StudioIDE.jsx');
    const ids = [...ide.slice(ide.indexOf('const ACTIVITIES'), ide.indexOf('].filter((a) => PHASE2')).matchAll(/id: '(\w+)'/g)].map((m) => m[1]);
    const reach = new Set([...RAIL.flat().map(([id]) => id), ...Object.keys(DESIGN_OF), ...COVENANT_TABS.map(([id]) => id)]);
    expect(ids.filter((id) => !reach.has(id))).toEqual([]);
    expect(railOn('covenant', 'tx')).toBe(true);
    expect(railOn('look', 'look')).toBe(true);
    expect(ide).not.toContain('desk-more');
  });
  it('has five phone and tablet modes', () => {
    expect(MODES.map(([, l]) => l)).toEqual(['Files', 'Code', 'Design', 'Preview', 'Terminal']);
    expect(modeOf('side', 'files')).toBe('files');
    expect(modeOf('side', 'canvas')).toBe('design');
    expect(modeOf('preview', 'files')).toBe('preview');
    expect(src('StudioIDE.jsx')).not.toContain('aria-label="Tools" ref={toolStripRef}');
  });
  it('lists covenant.sil first in the file tree', () => {
    expect(fileGroups(['index.html', 'covenant.sil'])[0]).toMatchObject({ id: 'covenant', paths: ['covenant.sil'] });
    expect(fileIcon('covenant.sil').label).toBe('SIL');
    expect(langOf('covenant.sil')).toBe('SilverScript');
  });
  it('offers a 320 preview and a cover preview', () => {
    const ide = src('StudioIDE.jsx');
    expect(ide).toMatch(/id: 'small', label: '320'[^}]*w: 320, h: 568/);
    expect(ide).toContain('<CoverCard');
  });
  it('keeps the Studio label in serif italic and imports its styles last', () => {
    const ide = src('StudioIDE.jsx');
    const css = [...ide.matchAll(/^import '(\.\/[^']+\.css)';/gm)].map((m) => m[1]);
    expect(css.at(-1)).toBe('./studioWorkspace.css');
    for (const f of ['ideCraft.css', 'studioDesk.css', 'studioWorkspace.css']) {
      const rules = [...src(f).matchAll(/ide-studio \{([^}]*)\}/g)].map((m) => m[1]);
      expect(rules.length).toBeGreaterThan(0);
      for (const r of rules) { expect(r).toContain('Instrument Serif'); expect(r).toContain('italic'); }
    }
  });
});

describe('Design and Assets inspector', () => {
  it('converts colours and measures contrast', () => {
    expect(hsvHex(hexHsv('#49eacb'))).toBe('#49eacb');
    expect(hslHex({ h: 0, s: 100, l: 50 })).toBe('#ff0000');
    expect(ratio('#000000', '#ffffff')).toBeCloseTo(21, 1);
    expect(contrastLevels(5).map(([, ok]) => ok)).toEqual([true, true, false]);
    expect(ratio(nearestPassing('#777777', '#888888'), '#888888')).toBeGreaterThanOrEqual(4.5);
    expect(paletteOf(page)[0].hex).toBe('#ff0000');
  });
  it('writes marked sections and keeps the creator code', () => {
    const one = putSection(page['style.css'].text, 'spacing', spacingCss());
    const two = putSection(one, 'spacing', layoutCss({ selector: '.a{}', kind: 'grid', columns: 3, gap: 16, align: 'center', justify: 'center' }));
    expect(two).toContain('.mine { color: red; }');
    expect(two.match(/covex-design:spacing:start/g)).toHaveLength(1);
    expect(readSection(two, 'spacing')).toContain('.a {');
    expect(spacingCss()).toContain('--space-2: 16px;');
  });
  it('writes type settings with self hosted fonts', () => {
    for (const f of OPEN_FONTS) expect(existsSync(new URL('../../../../public' + f.url, import.meta.url))).toBe(true);
    const roles = defaultRoles(); roles.headings.family = 'Inter';
    const css = typeCssFor({ roles, base: 16, step: 1.25, tabular: true, fonts: [OPEN_FONTS[0]] });
    expect(css).toContain('@font-face');
    expect(css).toContain('tabular-nums');
    expect(typeScale(16, 1.25)[1]).toBe(16);
  });
  it('adds shapes to the page and the 16:10 cover', () => {
    const o = { kind: 'polygon', sides: 6, size: 200, fill: '#49eacb' };
    const p = apply(page, writeBoard(page, 'page', addShape(boardOf(page, 'page'), o).board));
    expect(boardOf(p, 'page').items[0].mask).toBe('hexagon');
    expect(p['index.html'].text).toContain('<h1>Hello</h1>');
    const c = apply(page, writeBoard(page, 'cover', addShape(boardOf(page, 'cover'), o).board));
    expect(c['cover.svg'].text).toContain(COVER_MARK);
    expect(c['cover.svg'].text).toContain('viewBox="0 0 1600 1000"');
    expect(writeBoard({ 'cover.svg': { text: '<svg></svg>' } }, 'cover', boardOf({}, 'cover')).problem).toBeTruthy();
  });
  it('moves an empty old cover board to 16:10', () => {
    const doc = readCanvas(JSON.stringify({ boards: { cover: { w: 1600, h: 900, items: [] } } })).doc;
    expect(doc.boards.cover.h).toBe(1000);
  });
  it('warns about text outside the safe area and binds live values', () => {
    const svg = '<svg viewBox="0 0 1600 1000"><text x="10" y="500">Edge</text><text x="800" y="500">Middle</text></svg>';
    expect(outsideSafe({ 'cover.svg': { text: svg } })).toEqual(['Edge']);
    expect(bindCover(svg, 'pot').svg).toContain('{{pot}}');
    expect(bindCover(svg, 'other').problem).toBeTruthy();
    expect(addPageBinding('<body></body>', '<b>x</b>')).toMatch(/<b>x<\/b>\s*<\/body>/);
  });
  it('renders every section for the page and the cover', () => {
    const noop = () => {};
    for (const target of ['page', 'cover']) for (const [tab] of DESIGN_TABS) {
      const html = renderToStaticMarkup(createElement(DesignInspector, { files: page, tab, onTab: noop, target, onTarget: noop, write: noop, toast: noop, onInsert: noop, activePath: 'index.html', onJump: noop, cid: 'c', assets: { onUpload: noop, onSave: noop, onRemove: noop, onInsert: noop, setToast: noop }, cover: null, title: 'T', coverTool: null, onCanvas: noop }));
      expect(html).toContain('data-testid="sw-design"');
      expect(html).not.toMatch(/[\u2013\u2014]/);
    }
    expect(renderToStaticMarkup(createElement(CoverCard, { files: page, cover: null, title: 'T', safe: true }))).toContain('sw-cover-safe');
  });
});
