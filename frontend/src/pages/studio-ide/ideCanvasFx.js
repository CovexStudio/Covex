// ideCanvasFx.js. Studio Canvas design tools, part two (2026-12-16): crop shapes and masks,
// image filters, text outline and text shadow, gradient text, radial gradients, shadow offsets, blend
// modes, motion for cover and page elements, a grid, spacing measurements, and the brand kit.
// Every value here is plain data in covex-canvas.json and is written out as the creator's own CSS and SVG.
// Nothing is preset: an element has no effect until the creator turns one on.

const num = (v, d = 0) => (v !== null && v !== '' && Number.isFinite(+v) ? +v : d);
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const HEX = /^#[0-9a-f]{6}$/i;
const color = (v, d) => (HEX.test(String(v || '')) ? String(v).toLowerCase() : d);

/** Crop shapes. Points are fractions of the element box; circle, pill and rounded are drawn as curves. */
export const SHAPES = [
  ['', 'None'], ['circle', 'Circle'], ['rounded', 'Rounded'], ['pill', 'Pill'], ['triangle', 'Triangle'],
  ['diamond', 'Diamond'], ['pentagon', 'Pentagon'], ['hexagon', 'Hexagon'], ['octagon', 'Octagon'], ['star', 'Star'],
  ['burst', 'Burst'], ['arch', 'Arch'], ['heart', 'Heart'], ['arrow', 'Arrow'], ['chevron', 'Chevron'], ['slant', 'Slant'],
];
const regular = (n, r0 = 0.5, rot = -90) => Array.from({ length: n }, (_, k) => { const a = ((rot + (360 / n) * k) * Math.PI) / 180; return [0.5 + r0 * Math.cos(a), 0.5 + r0 * Math.sin(a)]; });
const starPts = (n, inner) => Array.from({ length: n * 2 }, (_, k) => { const a = ((-90 + (180 / n) * k) * Math.PI) / 180; const r0 = k % 2 ? inner : 0.5; return [0.5 + r0 * Math.cos(a), 0.5 + r0 * Math.sin(a)]; });
const heartPts = () => Array.from({ length: 48 }, (_, k) => { const t = (k / 48) * Math.PI * 2; const x = 16 * Math.sin(t) ** 3; const y = 13 * Math.cos(t) - 5 * Math.cos(2 * t) - 2 * Math.cos(3 * t) - Math.cos(4 * t); return [0.5 + x / 34, 0.47 - y / 33]; });
const archPts = () => [[0, 1], ...Array.from({ length: 25 }, (_, k) => { const a = Math.PI + (k / 24) * Math.PI; return [0.5 + 0.5 * Math.cos(a), 0.5 + 0.5 * Math.sin(a)]; }), [1, 1]];
export function shapePoints(kind) {
  switch (kind) {
    case 'triangle': return [[0.5, 0], [1, 1], [0, 1]];
    case 'diamond': return [[0.5, 0], [1, 0.5], [0.5, 1], [0, 0.5]];
    case 'pentagon': return regular(5);
    case 'hexagon': return [[0.25, 0], [0.75, 0], [1, 0.5], [0.75, 1], [0.25, 1], [0, 0.5]];
    case 'octagon': return [[0.3, 0], [0.7, 0], [1, 0.3], [1, 0.7], [0.7, 1], [0.3, 1], [0, 0.7], [0, 0.3]];
    case 'star': return starPts(5, 0.2);
    case 'burst': return starPts(12, 0.38);
    case 'arch': return archPts();
    case 'heart': return heartPts();
    case 'arrow': return [[0, 0.3], [0.6, 0.3], [0.6, 0], [1, 0.5], [0.6, 1], [0.6, 0.7], [0, 0.7]];
    case 'chevron': return [[0, 0], [0.75, 0], [1, 0.5], [0.75, 1], [0, 1], [0.25, 0.5]];
    case 'slant': return [[0.12, 0], [1, 0], [0.88, 1], [0, 1]];
    default: return null;
  }
}
const r4 = (v) => +v.toFixed(4);
/** CSS clip-path for a crop shape, or ''. */
export function shapeCss(kind) {
  if (kind === 'circle') return 'ellipse(50% 50% at 50% 50%)';
  if (kind === 'pill') return 'inset(0 round 9999px)';
  if (kind === 'rounded') return 'inset(0 round 18%)';
  const p = shapePoints(kind);
  return p ? 'polygon(' + p.map(([x, y]) => r4(x * 100) + '% ' + r4(y * 100) + '%').join(', ') + ')' : '';
}
/** SVG clipPath content in board units for an element box, or ''. */
export function shapeSvg(kind, b) {
  if (kind === 'circle') return '<ellipse cx="' + (b.x + b.w / 2) + '" cy="' + (b.y + b.h / 2) + '" rx="' + b.w / 2 + '" ry="' + b.h / 2 + '"/>';
  if (kind === 'pill' || kind === 'rounded') { const rr = kind === 'pill' ? Math.min(b.w, b.h) / 2 : Math.min(b.w, b.h) * 0.18; return '<rect x="' + b.x + '" y="' + b.y + '" width="' + b.w + '" height="' + b.h + '" rx="' + r4(rr) + '"/>'; }
  const p = shapePoints(kind);
  return p ? '<polygon points="' + p.map(([x, y]) => r4(b.x + x * b.w) + ',' + r4(b.y + y * b.h)).join(' ') + '"/>' : '';
}

export const BLENDS = ['normal', 'multiply', 'screen', 'overlay', 'darken', 'lighten', 'color-dodge', 'color-burn', 'hard-light', 'soft-light', 'difference', 'exclusion', 'hue', 'saturation', 'color', 'luminosity'];
export const FILTERS = [
  ['fB', 'Brightness', 0, 200, 100, '%'], ['fC', 'Contrast', 0, 200, 100, '%'], ['fS', 'Saturation', 0, 300, 100, '%'],
  ['fH', 'Hue', -180, 180, 0, 'deg'], ['fG', 'Grayscale', 0, 100, 0, '%'], ['fP', 'Sepia', 0, 100, 0, '%'], ['fI', 'Invert', 0, 100, 0, '%'],
];
/** Looks that set several filters at once. They only move the sliders; every value stays the creator's. */
export const LOOKS = [
  ['Original', {}], ['Vivid', { fS: 150, fC: 112 }], ['Mono', { fG: 100, fC: 110 }], ['Warm', { fP: 30, fS: 120, fB: 104 }],
  ['Cool', { fH: -18, fS: 110 }], ['Faded', { fC: 82, fS: 70, fB: 108 }], ['Noir', { fG: 100, fC: 150, fB: 90 }], ['Pop', { fS: 190, fC: 125 }],
];
export const ANIMS = [['', 'None'], ['fade', 'Fade'], ['slide', 'Slide'], ['scale', 'Scale'], ['pulse', 'Pulse'], ['typewriter', 'Typewriter'], ['float', 'Float']];
export const EASES = { smooth: 'cubic-bezier(0.22, 1, 0.36, 1)', linear: 'linear', 'ease-in': 'cubic-bezier(0.4, 0, 1, 1)', 'ease-out': 'cubic-bezier(0, 0, 0.2, 1)', 'ease-in-out': 'cubic-bezier(0.65, 0, 0.35, 1)', spring: 'cubic-bezier(0.34, 1.56, 0.64, 1)', steps: 'steps(6, end)' };
export const EASE_NAMES = [['smooth', 'Smooth'], ['ease-out', 'Ease out'], ['ease-in', 'Ease in'], ['ease-in-out', 'Ease in and out'], ['spring', 'Spring'], ['linear', 'Linear'], ['steps', 'Steps']];
const LOOPING = new Set(['pulse', 'float']);

/** The effect fields of an element, cleaned. Neutral values change nothing in the output. */
export function cleanFx(it, type) {
  const a = it?.anim && typeof it.anim === 'object' ? it.anim : {};
  const kind = ANIMS.some(([k]) => k === a.k) ? a.k : '';
  const o = {
    shX: clamp(num(it?.shX), -400, 400), shY: it?.shY == null || it?.shY === '' ? null : clamp(num(it?.shY), -400, 400), shA: clamp(num(it?.shA, 0.45), 0, 1),
    gtype: it?.gtype === 'radial' ? 'radial' : 'linear', mask: SHAPES.some(([k]) => k && k === it?.mask) ? it.mask : '',
    blend: BLENDS.includes(it?.blend) ? it.blend : 'normal',
    anim: { k: kind, dir: ['up', 'down', 'left', 'right'].includes(a.dir) ? a.dir : 'up', dur: clamp(num(a.dur, 0.8), 0.1, 30), delay: clamp(num(a.delay), 0, 30), ease: EASES[a.ease] ? a.ease : 'smooth', rep: a.rep === 'loop' ? 'loop' : 'once', hold: clamp(num(a.hold, 2), 0, 30), dist: clamp(num(a.dist, 6), 1, 20) },
  };
  for (const [k, , lo, hi, dv] of FILTERS) o[k] = clamp(num(it?.[k], dv), lo, hi);
  if (type === 'image' || type === 'video') Object.assign(o, { ox: clamp(num(it?.ox, 50), 0, 100), oy: clamp(num(it?.oy, 50), 0, 100), zoom: clamp(num(it?.zoom, 1), 1, 5) });
  if (type === 'text') Object.assign(o, {
    color2: color(it?.color2, ''), cangle: num(it?.cangle, 90), tsW: clamp(num(it?.tsW), 0, 60), tsC: color(it?.tsC, '#000000'),
    tShX: clamp(num(it?.tShX), -100, 100), tShY: clamp(num(it?.tShY), -100, 100), tShB: clamp(num(it?.tShB), 0, 40), tShC: color(it?.tShC, ''),
  });
  return o;
}
export const hasFilters = (i) => FILTERS.some(([k, , , , dv]) => i[k] !== undefined && i[k] !== dv);
const rgba = (hex, a) => 'rgba(' + parseInt(hex.slice(1, 3), 16) + ', ' + parseInt(hex.slice(3, 5), 16) + ', ' + parseInt(hex.slice(5, 7), 16) + ', ' + a + ')';

/** CSS filter value: blur in the given unit function plus the image filters, or ''. */
export function filterCss(i, len = (v) => v + 'px') {
  const f = [];
  if (i.blur) f.push('blur(' + len(i.blur) + ')');
  if (i.fB !== undefined && i.fB !== 100) f.push('brightness(' + i.fB + '%)');
  if (i.fC !== undefined && i.fC !== 100) f.push('contrast(' + i.fC + '%)');
  if (i.fS !== undefined && i.fS !== 100) f.push('saturate(' + i.fS + '%)');
  if (i.fH) f.push('hue-rotate(' + i.fH + 'deg)');
  if (i.fG) f.push('grayscale(' + i.fG + '%)');
  if (i.fP) f.push('sepia(' + i.fP + '%)');
  if (i.fI) f.push('invert(' + i.fI + '%)');
  return f.join(' ');
}
/** The box shadow offsets: the older single Shadow value drops the shadow a third of its blur. */
export const shadowY = (i) => (i.shY == null ? i.shadow / 3 : i.shY);
export function boxShadowCss(i, len = (v) => v + 'px') {
  if (!i.shadow && !i.shX && !(i.shY)) return '';
  return len(i.shX || 0) + ' ' + len(shadowY(i)) + ' ' + len(i.shadow) + ' ' + rgba(i.shadowColor || '#000000', i.shA ?? 0.45);
}
export function paintCss(c1, c2, angle, gtype) {
  if (c1 && c2) return gtype === 'radial' ? 'radial-gradient(circle at 50% 50%, ' + c1 + ', ' + c2 + ')' : 'linear-gradient(' + num(angle, 135) + 'deg, ' + c1 + ', ' + c2 + ')';
  return c1 || 'transparent';
}
/** Extra CSS declarations for text: gradient letters, outline and text shadow. */
export function textFxCss(i, len = (v) => v + 'px') {
  const d = [];
  if (i.color2) d.push(['background-image', 'linear-gradient(' + num(i.cangle, 90) + 'deg, ' + i.color + ', ' + i.color2 + ')'], ['-webkit-background-clip', 'text'], ['background-clip', 'text'], ['-webkit-text-fill-color', 'transparent']);
  if (i.tsW) d.push(['-webkit-text-stroke', len(i.tsW) + ' ' + i.tsC], ['paint-order', 'stroke fill']);
  if (i.tShC && (i.tShX || i.tShY || i.tShB)) d.push(['text-shadow', len(i.tShX) + ' ' + len(i.tShY) + ' ' + len(i.tShB) + ' ' + i.tShC]);
  return d;
}

// Motion. Entrances play once (and stay in place) or repeat with a pause; pulse and float keep moving.
// Every element ends where the creator placed it, so the cover's designed frame is the resting frame.
const pctOf = (a, total) => +((a / total) * 100).toFixed(2);
function frames(i, unit) {
  const a = i.anim; const D = a.dist;
  const off = { up: [0, D], down: [0, -D], left: [D, 0], right: [-D, 0] }[a.dir];
  const u = (v) => unit(v);
  switch (a.k) {
    case 'fade': return [{ opacity: 0 }, {}];
    case 'slide': return [{ opacity: 0, t: u(off[0]) + ', ' + u(off[1]) }, {}];
    case 'scale': return [{ opacity: 0, s: 0.6 }, {}];
    case 'typewriter': return [{ clip: true }, {}];
    case 'pulse': return [{}, { s: 1.06 }];
    case 'float': return [{}, { t: '0, ' + u(-D / 3) }];
    default: return null;
  }
}
/** Duration, delay and whether an element's motion repeats. */
export function animTiming(i) {
  const a = i.anim; if (!a?.k) return null;
  const loop = LOOPING.has(a.k) || a.rep === 'loop';
  const cycle = LOOPING.has(a.k) ? a.dur : a.rep === 'loop' ? a.dur + a.hold : a.dur;
  return { loop, cycle, delay: a.delay, end: a.delay + (loop ? Infinity : a.dur) };
}
/**
 * Keyframes and the animation rule for one element.
 *   sel      the CSS selector of the element
 *   mode     'css' uses translate and scale (the element keeps its own rotate), 'svg' uses transform on an inner group
 *   unit     turns a distance in board percent into a CSS length
 */
export function animRule(i, sel, mode, unit, name, letters = 0) {
  const t = animTiming(i); const fr = t && frames(i, unit);
  if (!fr) return '';
  const a = i.anim;
  const decl = (f, base) => {
    const d = [];
    if (f.opacity !== undefined) d.push('opacity: ' + f.opacity);
    else if (base) d.push('opacity: ' + (i.opacity ?? 1));
    const tr = f.t || '0, 0'; const sc = f.s ?? 1;
    if (mode === 'svg') d.push('transform: translate(' + tr + ') scale(' + sc + ')');
    else { d.push('translate: ' + tr.replace(',', '')); d.push('scale: ' + sc); }
    if (f.clip) d.push(mode === 'svg' ? 'clip-path: inset(0 100% 0 0)' : 'clip-path: inset(0 100% 0 0)');
    else if (a.k === 'typewriter') d.push('clip-path: inset(0 0 0 0)');
    return d.join('; ');
  };
  const ease = a.k === 'typewriter' ? 'steps(' + Math.max(2, Math.min(60, letters || 12)) + ', end)' : EASES[a.ease];
  const L = [];
  if (LOOPING.has(a.k)) {
    L.push('@keyframes ' + name + ' { 0%, 100% { ' + decl(fr[0], true) + ' } 50% { ' + decl(fr[1], true) + ' } }');
    L.push(sel + ' { animation: ' + name + ' ' + a.dur + 's ' + ease + ' ' + a.delay + 's infinite both; }');
  } else if (a.rep === 'loop') {
    const p = pctOf(a.dur, a.dur + a.hold);
    L.push('@keyframes ' + name + ' { 0% { ' + decl(fr[0]) + ' } ' + p + '%, 100% { ' + decl(fr[1], true) + ' } }');
    L.push(sel + ' { animation: ' + name + ' ' + (a.dur + a.hold) + 's ' + ease + ' ' + a.delay + 's infinite both; }');
  } else {
    L.push('@keyframes ' + name + ' { from { ' + decl(fr[0]) + ' } to { ' + decl(fr[1], true) + ' } }');
    L.push(sel + ' { animation: ' + name + ' ' + a.dur + 's ' + ease + ' ' + a.delay + 's 1 both; }');
  }
  if (mode === 'svg') L.push(sel + ' { transform-box: fill-box; transform-origin: center; }');
  return L.join('\n');
}
export const isMoving = (board) => board.items.some((i) => !i.hidden && i.anim?.k);

// Grid and spacing.
export const snapTo = (v, g) => (g > 0 ? Math.round(v / g) * g : v);
/** Distances from a box to its nearest neighbours (or the board edge) on all four sides. */
export function measure(b, others, board) {
  const out = [];
  const cy = b.y + b.h / 2; const cx = b.x + b.w / 2;
  const ov = (a0, a1, b0, b1) => a0 < b1 && b0 < a1;
  let L = { at: 0, by: null }; let R = { at: board.w, by: null }; let T = { at: 0, by: null }; let B = { at: board.h, by: null };
  for (const o of others) {
    if (ov(b.y, b.y + b.h, o.y, o.y + o.h)) {
      if (o.x + o.w <= b.x && o.x + o.w > L.at) L = { at: o.x + o.w, by: o.id };
      if (o.x >= b.x + b.w && o.x < R.at) R = { at: o.x, by: o.id };
    }
    if (ov(b.x, b.x + b.w, o.x, o.x + o.w)) {
      if (o.y + o.h <= b.y && o.y + o.h > T.at) T = { at: o.y + o.h, by: o.id };
      if (o.y >= b.y + b.h && o.y < B.at) B = { at: o.y, by: o.id };
    }
  }
  if (b.x > L.at) out.push({ side: 'left', x1: L.at, y1: cy, x2: b.x, y2: cy, d: Math.round(b.x - L.at), by: L.by });
  if (R.at > b.x + b.w) out.push({ side: 'right', x1: b.x + b.w, y1: cy, x2: R.at, y2: cy, d: Math.round(R.at - b.x - b.w), by: R.by });
  if (b.y > T.at) out.push({ side: 'top', x1: cx, y1: T.at, x2: cx, y2: b.y, d: Math.round(b.y - T.at), by: T.by });
  if (B.at > b.y + b.h) out.push({ side: 'bottom', x1: cx, y1: b.y + b.h, x2: cx, y2: B.at, d: Math.round(B.at - b.y - b.h), by: B.by });
  return out;
}

// Layers: move a set of layers so they sit just under (in front of) a target layer.
export function moveLayers(items, ids, targetId, after) {
  const moving = items.filter((i) => ids.includes(i.id));
  if (!moving.length || ids.includes(targetId)) return items;
  const rest = items.filter((i) => !ids.includes(i.id));
  const k = rest.findIndex((i) => i.id === targetId);
  if (k < 0) return items;
  const at = after ? k + 1 : k;
  return [...rest.slice(0, at), ...moving, ...rest.slice(at)];
}
/** Range selection in layer order, as in Figma and Canva (Shift click). */
export function rangeIds(items, from, to) {
  const a = items.findIndex((i) => i.id === from); const b = items.findIndex((i) => i.id === to);
  if (a < 0 || b < 0) return [to];
  const [s, e] = a < b ? [a, b] : [b, a];
  return items.slice(s, e + 1).map((i) => i.id);
}

// Brand kit: colours, gradients, fonts and logos a creator reuses across events. Kept in this browser,
// one kit per creator wallet (or one for this browser before a wallet is connected).
export const KIT_MAX = { colors: 40, gradients: 24, fonts: 16, logos: 12 };
export const LOGO_MAX_BYTES = 600 * 1024;
export const kitKey = (who) => 'covex:brand-kit:v1:' + (who ? String(who).toLowerCase().slice(0, 120) : 'this-browser');
export const emptyKit = () => ({ colors: [], gradients: [], fonts: [], logos: [] });
export function cleanKit(k) {
  const o = emptyKit();
  if (!k || typeof k !== 'object') return o;
  o.colors = [...new Set((Array.isArray(k.colors) ? k.colors : []).map((c) => color(c, '')).filter(Boolean))].slice(0, KIT_MAX.colors);
  o.gradients = (Array.isArray(k.gradients) ? k.gradients : []).map((g) => ({ a: color(g?.a, ''), b: color(g?.b, ''), angle: num(g?.angle, 135), type: g?.type === 'radial' ? 'radial' : 'linear' })).filter((g) => g.a && g.b).slice(0, KIT_MAX.gradients);
  o.fonts = (Array.isArray(k.fonts) ? k.fonts : []).map((f) => ({ label: String(f?.label || '').slice(0, 60), stack: String(f?.stack || '').replace(/[;{}<>]/g, '').slice(0, 200), weight: clamp(Math.round(num(f?.weight, 600) / 100) * 100, 100, 900), size: clamp(num(f?.size, 0), 0, 1000) })).filter((f) => f.stack).slice(0, KIT_MAX.fonts);
  o.logos = (Array.isArray(k.logos) ? k.logos : []).filter((l) => /^[a-z0-9][a-z0-9._-]{0,60}\.(png|jpe?g|webp|svg)$/i.test(String(l?.name || '')) && typeof l?.data === 'string' && l.data.length < LOGO_MAX_BYTES * 1.4).map((l) => ({ name: l.name, data: l.data, w: num(l.w, 0), h: num(l.h, 0) })).slice(0, KIT_MAX.logos);
  return o;
}
export function readKit(store, who) {
  try { const t = store?.getItem(kitKey(who)); return t ? cleanKit(JSON.parse(t)) : emptyKit(); } catch { return emptyKit(); }
}
/** Saves the kit. Returns '' or the reason it could not be saved (for example the browser storage is full). */
export function saveKit(store, who, kit) {
  try { store.setItem(kitKey(who), JSON.stringify(cleanKit(kit))); return ''; } catch (e) { return String(e?.name === 'QuotaExceededError' ? 'This browser has no room left for the brand kit. Remove a logo and try again.' : e?.message || e); }
}
export const safeName = (s) => (String(s || 'logo').toLowerCase().replace(/\.[a-z0-9]+$/, '').replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48) || 'logo');
