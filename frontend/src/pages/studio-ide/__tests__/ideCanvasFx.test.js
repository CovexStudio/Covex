import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { cleanFx, shapeCss, shapeSvg, shapePoints, SHAPES, filterCss, boxShadowCss, animRule, animTiming, measure, moveLayers, rangeIds, cleanKit, readKit, saveKit, kitKey, snapTo, textFxCss, safeName, LOOKS, FILTERS } from '../ideCanvasFx.js';
import { readCanvas, writeCanvas, canvasCss, canvasSvg, canvasHtml, newItem, emptyBoard } from '../ideCanvas.js';
import { keyOut, toTensorData, maskFrom } from '../ideBgRemove.js';
import { svgCoverProblem } from '../../../lib/platform/movingCover.js';

const memStore = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)) }; };
const board = (items, kind = 'cover') => ({ ...emptyBoard(kind), items: readCanvas(JSON.stringify({ boards: { cover: { items } } })).doc.boards.cover.items });

describe('Canvas effects data', () => {
  it('neutral effects leave older designs unchanged', () => {
    const old = { boards: { page: { items: [{ id: 'a1', type: 'rect', x: 10, y: 10, w: 100, h: 50, shadow: 12, blur: 2 }] } } };
    const d = readCanvas(JSON.stringify(old)).doc;
    expect(readCanvas(writeCanvas(d)).doc).toEqual(d);
    const css = canvasCss(d.boards.page);
    expect(css).toContain('box-shadow: 0cqw 0.2778cqw 0.8333cqw rgba(0, 0, 0, 0.45)');
    expect(css).toContain('filter: blur(0.1389cqw)');
    expect(css).not.toContain('clip-path');
    expect(css).not.toContain('@keyframes');
  });
  it('cleans and clamps every new field', () => {
    const f = cleanFx({ mask: 'star', blend: 'screen', fB: 500, fH: -999, anim: { k: 'slide', dir: 'left', dur: 99, ease: 'nope' }, shY: '' }, 'image');
    expect(f.mask).toBe('star'); expect(f.blend).toBe('screen'); expect(f.fB).toBe(200); expect(f.fH).toBe(-180);
    expect(f.anim).toMatchObject({ k: 'slide', dir: 'left', dur: 30, ease: 'smooth', rep: 'once' }); expect(f.shY).toBe(null);
    expect(cleanFx({ mask: 'bad', anim: { k: 'spin' } }, 'rect')).toMatchObject({ mask: '', anim: { k: '' } });
    expect(cleanFx({}, 'text')).toMatchObject({ color2: '', tsW: 0, tShC: '' });
  });
  it('every crop shape gives a CSS clip path and an SVG shape', () => {
    for (const [k] of SHAPES.filter(([k0]) => k0)) {
      expect(shapeCss(k)).toMatch(/^(polygon|ellipse|inset)\(/);
      expect(shapeSvg(k, { x: 0, y: 0, w: 100, h: 50 })).toMatch(/^<(polygon|ellipse|rect) /);
      const p = shapePoints(k); if (p) for (const [x, y] of p) { expect(x).toBeGreaterThanOrEqual(-0.001); expect(x).toBeLessThanOrEqual(1.001); expect(y).toBeGreaterThanOrEqual(-0.001); expect(y).toBeLessThanOrEqual(1.001); }
    }
    expect(shapeCss('')).toBe('');
  });
  it('filters, shadows and text effects write plain CSS', () => {
    expect(filterCss({ blur: 0, fB: 120, fC: 100, fS: 100, fH: 30, fG: 0, fP: 0, fI: 0 })).toBe('brightness(120%) hue-rotate(30deg)');
    expect(boxShadowCss({ shadow: 0, shX: 0, shY: null })).toBe('');
    expect(boxShadowCss({ shadow: 10, shX: 4, shY: 6, shA: 0.3, shadowColor: '#112233' })).toBe('4px 6px 10px rgba(17, 34, 51, 0.3)');
    const t = Object.fromEntries(textFxCss({ color: '#ffffff', color2: '#49eacb', cangle: 90, tsW: 2, tsC: '#000000', tShX: 1, tShY: 2, tShB: 3, tShC: '#000000' }));
    expect(t['-webkit-text-stroke']).toBe('2px #000000'); expect(t['background-clip']).toBe('text'); expect(t['text-shadow']).toBe('1px 2px 3px #000000');
    for (const [, v] of LOOKS) for (const k of Object.keys(v)) expect(FILTERS.some(([f]) => f === k)).toBe(true);
  });
});

describe('Canvas motion', () => {
  it('entrances end in place and loops keep moving', () => {
    const it0 = { id: 'a1', opacity: 1, anim: { k: 'slide', dir: 'up', dur: 1, delay: 0.5, ease: 'smooth', rep: 'once', hold: 2, dist: 6 } };
    const css = animRule(it0, '.x', 'css', (v) => v + 'cqw', 'k1');
    expect(css).toContain('@keyframes k1 { from { opacity: 0; translate: 0cqw 6cqw; scale: 1 } to { opacity: 1; translate: 0 0; scale: 1 } }');
    expect(css).toContain('.x { animation: k1 1s cubic-bezier(0.22, 1, 0.36, 1) 0.5s 1 both; }');
    const loop = animRule({ ...it0, anim: { ...it0.anim, rep: 'loop' } }, '.x', 'svg', (v) => v * 16 + 'px', 'k2');
    expect(loop).toContain('33.33%, 100%'); expect(loop).toContain('infinite'); expect(loop).toContain('transform-box: fill-box');
    expect(animRule({ id: 'b', anim: { k: 'pulse', dur: 2, delay: 0, ease: 'linear', dist: 6 } }, '.y', 'css', (v) => v + 'px', 'k3')).toContain('50% { opacity: 1; translate: 0 0; scale: 1.06 }');
    expect(animRule({ id: 'c', anim: { k: 'typewriter', dur: 2, delay: 0, ease: 'smooth' } }, '.t', 'css', (v) => v + 'px', 'k4', 10)).toContain('steps(10, end)');
    expect(animTiming({ anim: { k: 'fade', dur: 1, delay: 2, rep: 'once' } })).toMatchObject({ loop: false, end: 3 });
    expect(animTiming({ anim: { k: 'float', dur: 3, delay: 0 } }).loop).toBe(true);
    expect(animRule({ id: 'd', anim: { k: '' } }, '.z', 'css', (v) => v, 'k5')).toBe('');
  });
  it('a moving cover SVG passes the cover review and keeps a still frame for reduced motion', () => {
    const b = board([
      { id: 'a1', type: 'text', x: 100, y: 100, w: 800, h: 160, text: 'Kaspa night', color: '#ffffff', color2: '#49eacb', tsW: 2, tShC: '#000000', tShY: 4, tShB: 6, anim: { k: 'typewriter', dur: 2 } },
      { id: 'b2', type: 'rect', x: 0, y: 600, w: 1600, h: 300, fill: '#49eacb', fill2: '#0b2b25', gtype: 'radial', mask: 'arch', fB: 120, shadow: 20, shX: 4, shY: 8, anim: { k: 'float', dur: 4, dist: 3 } },
      { id: 'c3', type: 'ellipse', x: 1200, y: 100, w: 200, h: 200, fill: '#ffffff', fG: 100, fP: 40, fI: 10, blend: 'screen', anim: { k: 'pulse', dur: 2 } },
    ]);
    const svg = canvasSvg(b);
    expect(svgCoverProblem(svg)).toBe('');
    expect(svg).toContain('@keyframes aa1'); expect(svg).toContain('prefers-reduced-motion');
    expect(svg).toContain('<radialGradient id="g-b2"'); expect(svg).toContain('<clipPath id="m-b2">'); expect(svg).toContain('paint-order="stroke fill"');
    expect(canvasSvg(b, { still: true })).not.toContain('@keyframes');
    const css = canvasCss({ ...b, w: 1600, h: 900 });
    expect(css).toContain('clip-path: polygon('); expect(css).toContain('mix-blend-mode: screen'); expect(css).toContain('@keyframes cvx-a-c3');
    expect(css).toContain('animation: none !important');
  });
  it('zoomed images are cropped inside their own frame', () => {
    const b = { ...emptyBoard('page'), items: readCanvas(JSON.stringify({ boards: { page: { items: [{ id: 'i1', type: 'image', src: 'assets/a.png', x: 0, y: 0, w: 400, h: 300, zoom: 2, ox: 20, oy: 80 }] } } })).doc.boards.page.items };
    expect(canvasHtml(b)).toContain('cvx-c-crop'); expect(canvasCss(b)).toContain('transform: scale(2); transform-origin: 20% 80%');
    expect(canvasSvg(b)).toContain('<clipPath id="c-i1">');
  });
});

describe('Canvas layout helpers', () => {
  const items = [{ id: 'a1', x: 0, y: 0, w: 100, h: 100 }, { id: 'b2', x: 200, y: 0, w: 100, h: 100 }, { id: 'c3', x: 0, y: 300, w: 100, h: 100 }];
  it('measures gaps to the nearest neighbour or the board edge', () => {
    const m = measure({ x: 120, y: 20, w: 40, h: 40 }, items, { w: 1000, h: 800 });
    expect(m.find((x) => x.side === 'left').d).toBe(20); expect(m.find((x) => x.side === 'right').d).toBe(40); expect(m.find((x) => x.side === 'top').d).toBe(20); expect(m.find((x) => x.side === 'bottom').d).toBe(740);
    expect(measure({ x: 0, y: 120, w: 100, h: 50 }, items, { w: 1000, h: 800 }).find((x) => x.side === 'bottom').d).toBe(130);
  });
  it('restacks layers by drag and picks ranges', () => {
    expect(moveLayers(items, ['a1'], 'c3', true).map((i) => i.id)).toEqual(['b2', 'c3', 'a1']);
    expect(moveLayers(items, ['c3'], 'a1', false).map((i) => i.id)).toEqual(['c3', 'a1', 'b2']);
    expect(moveLayers(items, ['a1'], 'a1', true)).toBe(items);
    expect(rangeIds(items, 'c3', 'a1')).toEqual(['a1', 'b2', 'c3']);
    expect(snapTo(37, 20)).toBe(40); expect(snapTo(37, 0)).toBe(37);
  });
  it('keeps a brand kit per creator wallet', () => {
    const s = memStore();
    expect(saveKit(s, 'kaspa:qabc', { colors: ['#49EACB', 'red', '#49eacb'], gradients: [{ a: '#000000', b: '#ffffff', angle: 45 }], fonts: [{ label: 'Serif', stack: 'Georgia, serif', weight: 700 }], logos: [{ name: 'Mark.png', data: 'AAAA' }, { name: 'ok.png', data: 'AAAA' }] })).toBe('');
    const k = readKit(s, 'kaspa:qabc');
    expect(k.colors).toEqual(['#49eacb']); expect(k.gradients[0]).toMatchObject({ type: 'linear', angle: 45 }); expect(k.fonts[0].weight).toBe(700); expect(k.logos.map((l) => l.name)).toEqual(['Mark.png', 'ok.png']);
    expect(readKit(s, 'kaspa:qother').colors).toEqual([]);
    expect(kitKey('')).toBe('covex:brand-kit:v1:this-browser');
    expect(cleanKit(null).logos).toEqual([]); expect(safeName('My Logo (1).PNG')).toBe('my-logo-1');
  });
});

describe('Background removal helpers', () => {
  it('keys out a flat background from the edges and keeps the subject', () => {
    const w = 20; const h = 20; const d = new Uint8ClampedArray(w * h * 4);
    for (let k = 0; k < w * h; k += 1) { const x = k % w; const y = Math.floor(k / w); const inside = x > 6 && x < 13 && y > 6 && y < 13; d.set(inside ? [200, 20, 20, 255] : [250, 250, 250, 255], k * 4); }
    keyOut(d, w, h, 30, 10);
    expect(d[3]).toBe(0); expect(d[(10 * w + 10) * 4 + 3]).toBe(255);
  });
  it('prepares the model input and reads its mask', () => {
    const px = new Uint8ClampedArray(4 * 4 * 4).fill(255);
    const t = toTensorData(px, 4); expect(t.length).toBe(48); expect(t[0]).toBeCloseTo((1 - 0.485) / 0.229, 4);
    const m = maskFrom(new Float32Array([0, 0.5, 1])); expect(m[0]).toBe(0); expect(m[2]).toBe(255);
  });
  it('the engine and model are served by Covex itself', () => {
    const src = readFileSync(new URL('../ideBgRemove.js', import.meta.url), 'utf8');
    expect(src).not.toMatch(/https?:\/\//); expect(src).toContain('/vendor/bgremove/u2netp.onnx');
  });
});

describe('Canvas copy', () => {
  it('uses plain words with no dashes or the word template', () => {
    for (const f of ['../IdeCanvas.jsx', '../ideCanvasFx.js', '../ideBgRemove.js', '../ideCanvasExport.js']) {
      const src = readFileSync(new URL(f, import.meta.url), 'utf8');
      expect(src).not.toMatch(/[\u2013\u2014]/); expect(src.toLowerCase()).not.toContain('template');
    }
  });
});
