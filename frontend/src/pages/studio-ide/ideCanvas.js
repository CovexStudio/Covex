// ideCanvas.js. Studio Canvas: free placement design tools in the spirit of Figma, Framer,
// Webflow and Penpot. The creator's design lives in covex-canvas.json. Studio writes it out as plain
// HTML and CSS between markers in index.html and style.css, and as cover.svg for the cover. Nothing is
// preset: every board starts empty.

import { cleanFx, filterCss, boxShadowCss, paintCss, textFxCss, shapeCss, shapeSvg, shadowY, animRule } from './ideCanvasFx.js';

export const CANVAS_FILE = 'covex-canvas.json';
export const HTML_START = '<!-- covex-canvas:start -->';
export const HTML_END = '<!-- covex-canvas:end -->';
export const CSS_START = '/* covex-canvas:start */';
export const CSS_END = '/* covex-canvas:end */';
export const BOARD_SIZES = [
  ['wide', 'Desktop 1440 by 900', 1440, 900],
  ['full', 'Full HD 1920 by 1080', 1920, 1080],
  ['tablet', 'Tablet 768 by 1024', 768, 1024],
  ['phone', 'Phone 390 by 844', 390, 844],
  ['square', 'Square 1080 by 1080', 1080, 1080],
  ['cover', 'Cover 1600 by 1000', 1600, 1000],
];
export const FONT_STACKS = [
  ['System sans', 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif'],
  ['Humanist', '"Gill Sans", "Gill Sans MT", Calibri, "Trebuchet MS", sans-serif'],
  ['Geometric', 'Avenir, Montserrat, Corbel, "URW Gothic", sans-serif'],
  ['Serif', 'Charter, "Bitstream Charter", "Sitka Text", Cambria, Georgia, serif'],
  ['Didone', 'Didot, "Bodoni MT", "Noto Serif Display", Georgia, serif'],
  ['Slab', 'Rockwell, "Roboto Slab", "DejaVu Serif", serif'],
  ['Mono', 'ui-monospace, "Cascadia Code", Menlo, Consolas, monospace'],
  ['Rounded', 'ui-rounded, "SF Pro Rounded", "Arial Rounded MT Bold", sans-serif'],
  ['Condensed', '"Arial Narrow", "Roboto Condensed", "Helvetica Neue", sans-serif'],
  ['Handwritten', '"Segoe Print", "Bradley Hand", Chilanka, cursive'],
];
const num = (v, d = 0) => (Number.isFinite(+v) ? +v : d);
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const HEX = /^#[0-9a-f]{6}$/i;
const color = (v, d) => (HEX.test(String(v || '')) ? String(v).toLowerCase() : d);

export function emptyBoard(kind = 'page') {
  const s = kind === 'cover' ? [1600, 1000] : [1440, 900];
  return { w: s[0], h: s[1], bg: { color: '#05070a', color2: '', angle: 135, gtype: 'linear', image: '', fit: 'cover' }, space: 0, items: [] };
}
export function emptyCanvas() { return { v: 1, boards: { page: emptyBoard('page'), cover: emptyBoard('cover') } }; }

let seq = 0;
export function newId(items = []) {
  const used = new Set(items.map((i) => i.id));
  let id;
  do { seq += 1; id = 'e' + Date.now().toString(36).slice(-4) + seq.toString(36); } while (used.has(id));
  return id;
}

function cleanItem(it, i) {
  const type = ['text', 'rect', 'ellipse', 'line', 'image', 'video', 'group'].includes(it?.type) ? it.type : 'rect';
  const o = {
    id: /^[a-z][a-z0-9]{1,15}$/.test(String(it?.id || '')) ? it.id : 'e' + i.toString(36) + 'x',
    type, name: String(it?.name || '').slice(0, 60),
    x: num(it?.x), y: num(it?.y), w: Math.max(1, num(it?.w, 100)), h: Math.max(1, num(it?.h, 100)),
    r: num(it?.r) % 360, opacity: clamp(num(it?.opacity, 1), 0, 1), hidden: !!it?.hidden, locked: !!it?.locked,
    fill: it?.fill === '' ? '' : color(it?.fill, type === 'text' ? '' : '#49eacb'), fill2: color(it?.fill2, ''), angle: num(it?.angle, 135),
    stroke: color(it?.stroke, '#ffffff'), strokeW: clamp(num(it?.strokeW), 0, 200), radius: clamp(num(it?.radius), 0, 2000),
    shadow: clamp(num(it?.shadow), 0, 200), shadowColor: color(it?.shadowColor, '#000000'), blur: clamp(num(it?.blur), 0, 100),
    pad: clamp(num(it?.pad), 0, 400), group: /^[a-z][a-z0-9]{1,15}$/.test(String(it?.group || '')) ? it.group : '',
    link: /^(https:\/\/|[a-z0-9_-]+\.html$|#)/i.test(String(it?.link || '')) ? String(it.link).slice(0, 300) : '',
  };
  if (type === 'text') Object.assign(o, {
    text: String(it?.text ?? 'Text').slice(0, 4000), font: String(it?.font || FONT_STACKS[0][1]).replace(/[;{}<>]/g, '').slice(0, 200),
    size: clamp(num(it?.size, 48), 4, 1000), weight: clamp(Math.round(num(it?.weight, 600) / 100) * 100, 100, 900), color: color(it?.color, '#ffffff'),
    align: ['left', 'center', 'right', 'justify'].includes(it?.align) ? it.align : 'left', valign: ['top', 'middle', 'bottom'].includes(it?.valign) ? it.valign : 'top',
    lh: clamp(num(it?.lh, 1.15), 0.5, 4), ls: clamp(num(it?.ls), -20, 100), italic: !!it?.italic, upper: !!it?.upper, underline: !!it?.underline,
  });
  if (['compact','wide'].includes(it?.viewport)) o.viewport = it.viewport;
  if (Number.isFinite(it?.ratio) && it.ratio > 0 && it.ratio <= 100000) o.ratio = it.ratio;
  Object.assign(o, cleanFx(it, type));
  if (type === 'image' || type === 'video') Object.assign(o, { src: /^assets\/[A-Za-z0-9._/-]+$/.test(String(it?.src || '')) ? it.src : '', fit: it?.fit === 'contain' ? 'contain' : 'cover', alt: String(it?.alt || '').slice(0, 200) });
  return o;
}
function cleanBoard(b, kind) {
  const e = emptyBoard(kind);
  // An empty cover board saved at the old 16:9 size takes the 16:10 card shape.
  if (kind === 'cover' && b?.w === 1600 && b?.h === 900 && !b.items?.length) b = { ...b, h: 1000 };
  const bg = b?.bg || {};
  return {
    w: clamp(Math.round(num(b?.w, e.w)), 100, 4000), h: clamp(Math.round(num(b?.h, e.h)), 100, 8000),
    bg: { color: color(bg.color, e.bg.color), color2: color(bg.color2, ''), angle: num(bg.angle, 135), gtype: bg.gtype === 'radial' ? 'radial' : 'linear', image: /^assets\/[A-Za-z0-9._/-]+$/.test(String(bg.image || '')) ? bg.image : '', fit: bg.fit === 'contain' ? 'contain' : 'cover' },
    space: clamp(num(b?.space), 0, 400),
    items: (Array.isArray(b?.items) ? b.items : []).slice(0, 400).map(cleanItem),
  };
}
/** Reads covex-canvas.json. A missing or broken file gives empty boards and the problem. */
export function readCanvas(text) {
  if (text == null || String(text).trim() === '') return { doc: emptyCanvas(), problem: '' };
  try {
    const j = JSON.parse(text);
    return { doc: { v: 1, boards: { page: cleanBoard(j?.boards?.page, 'page'), cover: cleanBoard(j?.boards?.cover, 'cover') } }, problem: '' };
  } catch (e) { return { doc: emptyCanvas(), problem: 'covex-canvas.json is not valid JSON: ' + String(e.message || e).slice(0, 120) }; }
}
export const writeCanvas = (doc) => JSON.stringify(doc, null, 2) + '\n';

export function newItem(type, board, extra = {}) {
  const w = type === 'text' ? Math.round(board.w * 0.4) : type === 'line' ? Math.round(board.w * 0.3) : Math.round(Math.min(board.w, board.h) * 0.25);
  const h = type === 'text' ? Math.round(board.h * 0.12) : type === 'line' ? 4 : w;
  const base = { id: newId(board.items), type, x: Math.round((board.w - w) / 2), y: Math.round((board.h - h) / 2), w, h };
  if (type === 'text') Object.assign(base, { text: 'Your words', size: Math.round(board.w / 24), fill: '' });
  if (type === 'line') Object.assign(base, { fill: '#ffffff' });
  return cleanItem({ ...base, ...extra }, board.items.length);
}

// A toolbar click has no target point. Try the centre, then open space
// beneath existing layers. Explicit keyboard placement remains centred.
export function libraryItem(type, board) {
  const item = newItem(type, board);
  // A new toolbar text layer should fit a short label on shallow covers.
  if (type === 'text') item.size = Math.min(item.size, Math.max(12, Math.floor(item.w / 12)));
  const visible = board.items.filter(i => !i.hidden);
  function fits(x, y) {
    return x >= 0 && y >= 0 && x + item.w <= board.w && y + item.h <= board.h &&
      !visible.some(i => i.x < x + item.w && x < i.x + i.w && i.y < y + item.h && y < i.y + i.h);
  }
  if (fits(item.x, item.y)) return item;
  for (const layer of visible.slice().sort((a,b) => b.y + b.h - a.y - a.h)) {
    const y = layer.y + layer.h + 8;
    if (fits(layer.x, y)) return { ...item, x:layer.x, y };
    const x = layer.x + layer.w + 8;
    if (fits(x, layer.y)) return { ...item, x, y:layer.y };
  }
  // The edges above are not enough when a wide layer occupies the bottom
  // of the board. Scan the remaining horizontal gaps before falling back.
  const sorted = visible.slice().sort((a, b) => a.x - b.x);
  const starts = [8, ...visible.map(i => i.y + i.h + 8)];
  for (const y of starts) {
    if (y < 0 || y + item.h > board.h) continue;
    let x = 8;
    for (const i of sorted) {
      if (i.x >= x + item.w + 8) break;
      if (i.y + i.h <= y || i.y >= y + item.h) continue;
      x = Math.max(x, i.x + i.w + 8);
    }
    if (fits(x, y)) return { ...item, x, y };
  }
  return item;
}

// Geometry of the selection.
export function boundsOf(items) {
  if (!items.length) return null;
  const x = Math.min(...items.map((i) => i.x)); const y = Math.min(...items.map((i) => i.y));
  const r = Math.max(...items.map((i) => i.x + i.w)); const b = Math.max(...items.map((i) => i.y + i.h));
  return { x, y, w: r - x, h: b - y };
}
/** Aligns the chosen items to their joint bounds, or to the board when one item is chosen. */
export function align(items, ids, how, board) {
  const sel = items.filter((i) => ids.includes(i.id) && !i.locked);
  if (!sel.length) return items;
  const B = sel.length === 1 ? { x: 0, y: 0, w: board.w, h: board.h } : boundsOf(sel);
  return items.map((i) => {
    if (!ids.includes(i.id) || i.locked) return i;
    const n = { ...i };
    if (how === 'left') n.x = B.x; else if (how === 'hcenter') n.x = Math.round(B.x + (B.w - i.w) / 2); else if (how === 'right') n.x = B.x + B.w - i.w;
    else if (how === 'top') n.y = B.y; else if (how === 'vcenter') n.y = Math.round(B.y + (B.h - i.h) / 2); else if (how === 'bottom') n.y = B.y + B.h - i.h;
    return n;
  });
}
/** Even gaps between three or more items, across or down. */
export function distribute(items, ids, axis) {
  const sel = items.filter((i) => ids.includes(i.id) && !i.locked);
  if (sel.length < 3) return items;
  const p = axis === 'x' ? 'x' : 'y'; const s = axis === 'x' ? 'w' : 'h';
  const sorted = [...sel].sort((a, b) => a[p] - b[p]);
  const first = sorted[0]; const last = sorted[sorted.length - 1];
  const total = sorted.reduce((n, i) => n + i[s], 0);
  const gap = (last[p] + last[s] - first[p] - total) / (sorted.length - 1);
  const at = {}; let cur = first[p];
  for (const i of sorted) { at[i.id] = Math.round(cur); cur += i[s] + gap; }
  return items.map((i) => (at[i.id] === undefined ? i : { ...i, [p]: at[i.id] }));
}
/** Snaps a moving box to the board and other items. Returns the snapped box and the guide lines. */
export function snap(box, others, board, tol = 6) {
  const xs = [0, board.w / 2, board.w]; const ys = [0, board.h / 2, board.h];
  for (const o of others) { xs.push(o.x, o.x + o.w / 2, o.x + o.w); ys.push(o.y, o.y + o.h / 2, o.y + o.h); }
  const pick = (edges, lines) => {
    let best = null;
    for (const [off, v] of edges) for (const l of lines) { const d = l - v; if (Math.abs(d) <= tol && (!best || Math.abs(d) < Math.abs(best.d))) best = { d, l, off }; }
    return best;
  };
  const bx = pick([[0, box.x], [0.5, box.x + box.w / 2], [1, box.x + box.w]], xs);
  const by = pick([[0, box.y], [0.5, box.y + box.h / 2], [1, box.y + box.h]], ys);
  return { x: box.x + (bx ? bx.d : 0), y: box.y + (by ? by.d : 0), guides: { x: bx ? bx.l : null, y: by ? by.l : null } };
}
/** Moves the chosen items one step in the stack: up, down, top or bottom. Later items draw on top. */
export function reorder(items, ids, how) {
  const sel = items.filter((i) => ids.includes(i.id)); const rest = items.filter((i) => !ids.includes(i.id));
  if (how === 'top') return [...rest, ...sel];
  if (how === 'bottom') return [...sel, ...rest];
  const out = [...items];
  const order = how === 'up' ? [...out.keys()].reverse() : [...out.keys()];
  for (const k of order) {
    if (!ids.includes(out[k].id)) continue;
    const j = how === 'up' ? k + 1 : k - 1;
    if (j < 0 || j >= out.length || ids.includes(out[j].id)) continue;
    [out[k], out[j]] = [out[j], out[k]];
  }
  return out;
}
export function duplicateOnBoard(board, ids, items = board.items) {
  const box = boundsOf(items.filter(item => ids.includes(item.id)));
  if (!box) return {items, ids:[]};
  // Prefer an open adjacent slot. Keep groups together and preserve the
  // requested offset for deliberate edge overlaps when the board is crowded.
  const gap = 12;
  for (const [dx,dy] of [[box.w+gap,0],[0,box.h+gap],[-box.w-gap,0],[0,-box.h-gap]]) {
    const x = box.x + dx, y = box.y + dy;
    if (x < 0 || y < 0 || x + box.w > board.w || y + box.h > board.h) continue;
    if (board.items.some(i => !i.hidden && x < i.x+i.w && x+box.w > i.x && y < i.y+i.h && y+box.h > i.y)) continue;
    return duplicate(items, ids, dx, dy);
  }
  function offset(start, size, limit) {
    if (start < 0 || size + start > limit) return 0;
    const space = limit - start - size;
    return space >= 24 ? 24 : start >= 24 ? -24 : space;
  }
  return duplicate(items, ids, offset(box.x, box.w, board.w), offset(box.y, box.h, board.h));
}

export function duplicate(items, ids, dx = 24, dy = 24) {
  const out = [...items]; const fresh = [];
  const groups = new Map();
  for (const i of items) if (ids.includes(i.id)) {
    if (i.group && !groups.has(i.group)) groups.set(i.group, newId(items.map((item) => ({ id: item.group }))));
    const c = { ...i, id: newId([...out, ...fresh]), group: groups.get(i.group) || '',
      x: i.x + dx, y: i.y + dy, name: i.name ? (i.name + ' copy').slice(0, 60) : '' };
    fresh.push(c);
  }
  return { items: [...out, ...fresh], ids: fresh.map((i) => i.id) };
}
/** Groups move and select together. A group id is shared by its members. */
export function group(items, ids) {
  if (ids.length < 2) return items;
  const g = 'g' + newId(items).slice(1);
  return items.map((i) => (ids.includes(i.id) ? { ...i, group: g } : i));
}
export const ungroup = (items, ids) => items.map((i) => (ids.includes(i.id) ? { ...i, group: '' } : i));
export function withGroups(items, ids) {
  const gs = new Set(items.filter((i) => ids.includes(i.id) && i.group).map((i) => i.group));
  return items.filter((i) => ids.includes(i.id) || (i.group && gs.has(i.group))).map((i) => i.id);
}

// Output.
const pct = (v, of) => +((v / of) * 100).toFixed(4) + '%';
const cq = (v, of) => +((v / of) * 100).toFixed(4) + 'cqw';
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
export function canvasHtml(board) {
  const kids = board.items.filter((i) => !i.hidden).map((i) => {
    const cls = 'cvx-c cvx-c-' + i.id;
    let el;
    if (i.type === 'text') el = '<div class="' + cls + '"><span>' + esc(i.text).replace(/\n/g, '<br>') + '</span></div>';
    else if (i.type === 'image') el = !i.src ? '' : i.zoom > 1 ? '<div class="' + cls + ' cvx-c-crop"><img src="' + esc(i.src) + '" alt="' + esc(i.alt || '') + '" loading="lazy" decoding="async"></div>' : '<img class="' + cls + '" src="' + esc(i.src) + '" alt="' + esc(i.alt || '') + '" loading="lazy" decoding="async">';
    else if (i.type === 'video') el = i.src ? '<video class="' + cls + '" src="' + esc(i.src) + '" autoplay muted loop playsinline></video>' : '';
    else el = '<div class="' + cls + '" aria-hidden="true"></div>';
    if (el && i.link) el = '<a class="cvx-c-link' + (i.viewport ? ' cvx-link-' + i.id : '') + '" href="' + esc(i.link) + '">' + el + '</a>';
    return el ? '  ' + el : '';
  }).filter(Boolean);
  return HTML_START + '\n<section class="cvx-canvas" aria-label="Design">\n' + kids.join('\n') + (kids.length ? '\n' : '') + '</section>\n' + HTML_END;
}

export function canvasCss(board, fonts = []) {
  const W = board.w; const H = board.h; const bg = board.bg;
  const L = [CSS_START];
  for (const f of fonts) L.push('@font-face { font-family: "' + f.family.replace(/["\\]/g, '') + '"; src: url("' + f.path + '"); font-display: swap; }');
  const layers = [];
  if (bg.image) layers.push('url("' + bg.image + '") center / ' + bg.fit + ' no-repeat');
  if (bg.color2) layers.push(paintCss(bg.color, bg.color2, bg.angle, bg.gtype));
  L.push('.cvx-canvas { position: relative; width: 100%; max-width: ' + W + 'px; aspect-ratio: ' + W + ' / ' + H + '; margin: ' + (board.space ? board.space + 'px auto' : '0 auto') + '; container-type: inline-size; overflow: hidden; background: ' + (layers.length ? layers.join(', ') + ', ' : '') + bg.color + '; }');
  L.push('.cvx-canvas .cvx-c { position: absolute; box-sizing: border-box; margin: 0; }');
  L.push('.cvx-canvas .cvx-c-link { display: contents; }');
  if (board.items.some((i) => i.type === 'image' && i.zoom > 1)) L.push('.cvx-canvas .cvx-c-crop { overflow: hidden; } .cvx-canvas .cvx-c-crop img { display: block; width: 100%; height: 100%; }');
  const cqL = (v) => cq(v, W);
  board.items.forEach((i, z) => {
    if (i.hidden) return;
    const d = ['left: ' + pct(i.x, W), 'top: ' + pct(i.y, H), 'width: ' + pct(i.w, W), 'height: ' + pct(i.h, H), 'z-index: ' + (z + 1)];
    if (i.r) d.push('transform: rotate(' + i.r + 'deg)');
    if (i.opacity < 1) d.push('opacity: ' + i.opacity);
    if (i.type !== 'text' || i.fill) { if (i.type !== 'image' && i.type !== 'video') d.push('background: ' + paintCss(i.fill, i.fill2, i.angle, i.gtype)); }
    if (i.strokeW) d.push('border: ' + cq(i.strokeW, W) + ' solid ' + i.stroke);
    if (i.type === 'ellipse') d.push('border-radius: 50%'); else if (i.radius) d.push('border-radius: ' + cq(i.radius, W));
    const bs = boxShadowCss(i, cqL); if (bs) d.push((i.mask ? 'filter: drop-shadow(' : 'box-shadow: ') + bs + (i.mask ? ')' : ''));
    const fl = filterCss(i, cqL); if (fl) { const k = d.findIndex((x) => x.startsWith('filter: ')); if (k >= 0) d[k] += ' ' + fl; else d.push('filter: ' + fl); }
    if (i.mask) d.push('clip-path: ' + shapeCss(i.mask));
    if (i.blend && i.blend !== 'normal') d.push('mix-blend-mode: ' + i.blend);
    if (i.pad) d.push('padding: ' + cq(i.pad, W));
    if ((i.type === 'image' && !(i.zoom > 1)) || i.type === 'video') { d.push('object-fit: ' + i.fit, 'display: block'); if (i.ox !== 50 || i.oy !== 50) d.push('object-position: ' + i.ox + '% ' + i.oy + '%'); }
    if (i.type === 'text') {
      d.push('display: flex', 'flex-direction: column', 'justify-content: ' + ({ top: 'flex-start', middle: 'center', bottom: 'flex-end' }[i.valign]), 'font-family: ' + i.font, 'font-size: ' + cq(i.size, W), 'font-weight: ' + i.weight, 'line-height: ' + i.lh, 'color: ' + i.color, 'text-align: ' + i.align, 'white-space: pre-wrap', 'overflow-wrap: anywhere');
      if (i.ls) d.push('letter-spacing: ' + cq(i.ls, W));
      if (i.italic) d.push('font-style: italic');
      if (i.upper) d.push('text-transform: uppercase');
      if (i.underline) d.push('text-decoration: underline');
      for (const [k, v] of textFxCss(i, cqL)) d.push(k + ': ' + v);
    }
    L.push('.cvx-canvas .cvx-c-' + i.id + ' { ' + d.join('; ') + '; }');
    if (i.type === 'image' && i.zoom > 1) L.push('.cvx-canvas .cvx-c-' + i.id + ' img { object-fit: ' + i.fit + '; object-position: ' + i.ox + '% ' + i.oy + '%; transform: scale(' + i.zoom + '); transform-origin: ' + i.ox + '% ' + i.oy + '%; }');
    if (i.viewport) {
      // Hide the link too. Keyboard users must not reach an invisible target.
      const selector = '.cvx-canvas .' + (i.link ? 'cvx-link-' : 'cvx-c-') + i.id;
      const media = (i.viewport === 'compact' ? 'not all and ' : '') + '(max-width: 600px)';
      L.push('@media ' + media + ' { ' + selector + ' { display: none; } }');
    }
    if (i.anim?.k) L.push(animRule(i, '.cvx-canvas .cvx-c-' + i.id, 'css', (v) => v + 'cqw', 'cvx-a-' + i.id, String(i.text || '').length));
  });
  L.push('@media (prefers-reduced-motion: reduce) { .cvx-canvas video, .cvx-canvas .cvx-c { animation: none !important; } }');
  L.push(CSS_END);
  return L.join('\n');
}

/**
 * The board as an SVG. opts.href(src) may give an image's address (export inlines the pixels); opts.still
 * leaves motion out; opts.fontCss adds @font-face rules (export only).
 */
export function canvasSvg(board, opts = {}) {
  const W = board.w; const H = board.h; const bg = board.bg;
  const href = opts.href || ((p) => p);
  const defs = []; const out = []; const css = [];
  const grad = (id, c1, c2, angle, type, box) => {
    if (type === 'radial') return '<radialGradient id="' + id + '"' + (box ? ' gradientUnits="userSpaceOnUse" cx="' + (box.x + box.w / 2) + '" cy="' + (box.y + box.h / 2) + '" r="' + Math.hypot(box.w, box.h) / 2 + '"' : '') + '><stop offset="0" stop-color="' + c1 + '"/><stop offset="1" stop-color="' + c2 + '"/></radialGradient>';
    return '<linearGradient id="' + id + '" gradientTransform="rotate(' + (angle - 90) + ' 0.5 0.5)"><stop offset="0" stop-color="' + c1 + '"/><stop offset="1" stop-color="' + c2 + '"/></linearGradient>';
  };
  if (bg.color2) defs.push(grad('cvx-bg', bg.color, bg.color2, bg.angle, bg.gtype));
  out.push('<rect width="' + W + '" height="' + H + '" fill="' + (bg.color2 ? 'url(#cvx-bg)' : bg.color) + '"/>');
  if (bg.image) out.push('<image href="' + esc(href(bg.image)) + '" width="' + W + '" height="' + H + '" preserveAspectRatio="' + (bg.fit === 'contain' ? 'xMidYMid meet' : 'xMidYMid slice') + '"/>');
  const colorMatrix = (i) => {
    const f = [];
    if (i.fB !== undefined && i.fB !== 100) f.push('<feComponentTransfer><feFuncR type="linear" slope="' + i.fB / 100 + '"/><feFuncG type="linear" slope="' + i.fB / 100 + '"/><feFuncB type="linear" slope="' + i.fB / 100 + '"/></feComponentTransfer>');
    if (i.fC !== undefined && i.fC !== 100) { const c = i.fC / 100; const b = +(0.5 - 0.5 * c).toFixed(4); f.push('<feComponentTransfer><feFuncR type="linear" slope="' + c + '" intercept="' + b + '"/><feFuncG type="linear" slope="' + c + '" intercept="' + b + '"/><feFuncB type="linear" slope="' + c + '" intercept="' + b + '"/></feComponentTransfer>'); }
    if (i.fS !== undefined && i.fS !== 100) f.push('<feColorMatrix type="saturate" values="' + i.fS / 100 + '"/>');
    if (i.fH) f.push('<feColorMatrix type="hueRotate" values="' + i.fH + '"/>');
    if (i.fG) f.push('<feColorMatrix type="saturate" values="' + +(1 - i.fG / 100).toFixed(4) + '"/>');
    if (i.fP) { const p = i.fP / 100; const m = (a, b) => +(a + (b - a) * p).toFixed(4); f.push('<feColorMatrix type="matrix" values="' + [m(1, 0.393), m(0, 0.769), m(0, 0.189), 0, 0, m(0, 0.349), m(1, 0.686), m(0, 0.168), 0, 0, m(0, 0.272), m(0, 0.534), m(1, 0.131), 0, 0, 0, 0, 0, 1, 0].join(' ') + '"/>'); }
    if (i.fI) { const v = i.fI / 100; f.push('<feComponentTransfer><feFuncR type="table" tableValues="' + v + ' ' + (1 - v) + '"/><feFuncG type="table" tableValues="' + v + ' ' + (1 - v) + '"/><feFuncB type="table" tableValues="' + v + ' ' + (1 - v) + '"/></feComponentTransfer>'); }
    return f;
  };
  for (const i of board.items) {
    if (i.hidden || i.type === 'video') continue;
    const box = { x: i.x, y: i.y, w: i.w, h: i.h };
    const tf = i.r ? ' transform="rotate(' + i.r + ' ' + (i.x + i.w / 2) + ' ' + (i.y + i.h / 2) + ')"' : '';
    const op = i.opacity < 1 ? ' opacity="' + i.opacity + '"' : '';
    let fill = i.fill || 'none';
    if (i.fill && i.fill2) { defs.push(grad('g-' + i.id, i.fill, i.fill2, i.angle, i.gtype, i.gtype === 'radial' ? box : null)); fill = 'url(#g-' + i.id + ')'; }
    const st = i.strokeW ? ' stroke="' + i.stroke + '" stroke-width="' + i.strokeW + '"' : '';
    // One filter per element: blur, the image filters, then the drop shadow.
    const prims = [];
    if (i.blur) prims.push('<feGaussianBlur stdDeviation="' + i.blur / 2 + '"/>');
    prims.push(...colorMatrix(i));
    if (i.shadow || i.shX || i.shY) prims.push('<feDropShadow dx="' + (i.shX || 0) + '" dy="' + shadowY(i) + '" stdDeviation="' + (i.shadow / 2) + '" flood-color="' + i.shadowColor + '" flood-opacity="' + (i.shA ?? 0.45) + '"/>');
    let flt = '';
    if (prims.length) { defs.push('<filter id="s-' + i.id + '" x="-50%" y="-50%" width="200%" height="200%" color-interpolation-filters="sRGB">' + prims.join('') + '</filter>'); flt = ' filter="url(#s-' + i.id + ')"'; }
    let clip = '';
    if (i.mask) { defs.push('<clipPath id="m-' + i.id + '">' + shapeSvg(i.mask, box) + '</clipPath>'); clip = ' clip-path="url(#m-' + i.id + ')"'; }
    const blend = i.blend && i.blend !== 'normal' ? ' style="mix-blend-mode: ' + i.blend + '"' : '';
    const moving = !opts.still && i.anim?.k;
    // The shadow sits outside the crop shape, so the crop is drawn inside the filtered group.
    const g = (s0) => out.push('<g' + tf + op + flt + blend + '>' + (moving ? '<g class="a-' + i.id + '">' : '') + (clip ? '<g' + clip + '>' + s0 + '</g>' : s0) + (moving ? '</g>' : '') + '</g>');
    if (moving) css.push(animRule(i, '.a-' + i.id, 'svg', (v) => +((v * W) / 100).toFixed(2) + 'px', 'a' + i.id, String(i.text || '').length));
    if (i.type === 'ellipse') g('<ellipse cx="' + (i.x + i.w / 2) + '" cy="' + (i.y + i.h / 2) + '" rx="' + i.w / 2 + '" ry="' + i.h / 2 + '" fill="' + fill + '"' + st + '/>');
    else if (i.type === 'image') {
      if (i.src) {
        const z = i.zoom > 1 ? i.zoom : 1;
        const iw = i.w * z; const ih = i.h * z;
        const ix = i.x - (iw - i.w) * ((i.ox ?? 50) / 100); const iy = i.y - (ih - i.h) * ((i.oy ?? 50) / 100);
        const ax = (i.ox ?? 50) < 34 ? 'xMin' : (i.ox ?? 50) > 66 ? 'xMax' : 'xMid'; const ay = (i.oy ?? 50) < 34 ? 'YMin' : (i.oy ?? 50) > 66 ? 'YMax' : 'YMid';
        const img = '<image href="' + esc(href(i.src)) + '" x="' + +ix.toFixed(2) + '" y="' + +iy.toFixed(2) + '" width="' + +iw.toFixed(2) + '" height="' + +ih.toFixed(2) + '" preserveAspectRatio="' + (i.fit === 'contain' ? 'xMidYMid meet' : ax + ay + ' slice') + '"/>';
        if (z > 1 && !i.mask) { defs.push('<clipPath id="c-' + i.id + '"><rect x="' + i.x + '" y="' + i.y + '" width="' + i.w + '" height="' + i.h + '" rx="' + Math.min(i.radius, i.w / 2, i.h / 2) + '"/></clipPath>'); g('<g clip-path="url(#c-' + i.id + ')">' + img + '</g>'); } else g(img);
      }
    } else if (i.type === 'text') {
      const lines = String(i.text).split('\n');
      const ax = i.align === 'center' ? i.x + i.w / 2 : i.align === 'right' ? i.x + i.w : i.x;
      const anchor = i.align === 'center' ? 'middle' : i.align === 'right' ? 'end' : 'start';
      const lh = i.size * i.lh; const block = lh * lines.length;
      const y0 = i.valign === 'middle' ? i.y + (i.h - block) / 2 : i.valign === 'bottom' ? i.y + i.h - block : i.y;
      const bgBox = i.fill ? '<rect x="' + i.x + '" y="' + i.y + '" width="' + i.w + '" height="' + i.h + '" rx="' + i.radius + '" fill="' + fill + '"/>' : '';
      const spans = lines.map((l, k) => '<tspan x="' + ax + '" y="' + (y0 + lh * k + (lh - i.size) / 2 + i.size * 0.8) + '">' + esc(i.upper ? l.toUpperCase() : l) + '</tspan>').join('');
      let tfill = i.color;
      if (i.color2) { defs.push('<linearGradient id="t-' + i.id + '" gradientUnits="userSpaceOnUse" x1="' + i.x + '" y1="' + i.y + '" x2="' + (i.x + i.w) + '" y2="' + i.y + '" gradientTransform="rotate(' + ((i.cangle ?? 90) - 90) + ' ' + (i.x + i.w / 2) + ' ' + (i.y + i.h / 2) + ')"><stop offset="0" stop-color="' + i.color + '"/><stop offset="1" stop-color="' + i.color2 + '"/></linearGradient>'); tfill = 'url(#t-' + i.id + ')'; }
      const outline = i.tsW ? ' stroke="' + i.tsC + '" stroke-width="' + i.tsW * 2 + '" stroke-linejoin="round" paint-order="stroke fill"' : '';
      let tsh = '';
      if (i.tShC && (i.tShX || i.tShY || i.tShB)) { defs.push('<filter id="ts-' + i.id + '" x="-30%" y="-30%" width="160%" height="160%"><feDropShadow dx="' + i.tShX + '" dy="' + i.tShY + '" stdDeviation="' + i.tShB / 2 + '" flood-color="' + i.tShC + '" flood-opacity="1"/></filter>'); tsh = ' filter="url(#ts-' + i.id + ')"'; }
      g(bgBox + '<text font-family="' + esc(i.font) + '" font-size="' + i.size + '" font-weight="' + i.weight + '"' + (i.italic ? ' font-style="italic"' : '') + (i.ls ? ' letter-spacing="' + i.ls + '"' : '') + (i.underline ? ' text-decoration="underline"' : '') + ' fill="' + tfill + '"' + outline + tsh + ' text-anchor="' + anchor + '">' + spans + '</text>');
    } else g('<rect x="' + i.x + '" y="' + i.y + '" width="' + i.w + '" height="' + i.h + '" rx="' + Math.min(i.radius, i.w / 2, i.h / 2) + '" fill="' + fill + '"' + st + '/>');
  }
  const style = (opts.fontCss || '') + (css.length ? css.join('\n') + '\n@media (prefers-reduced-motion: reduce) { g[class^="a-"] { animation: none !important; } }' : '');
  return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + W + ' ' + H + '" width="' + W + '" height="' + H + '">\n' + (style ? '<style>' + style + '</style>\n' : '') + (defs.length ? '<defs>' + defs.join('') + '</defs>\n' : '') + out.join('\n') + '\n</svg>\n';
}

/** Puts a generated block between its markers, or adds it once when the markers are missing. */
export function putBlock(text, start, end, block, where) {
  const t = String(text || '');
  const a = t.indexOf(start); const b = a >= 0 ? t.indexOf(end, a) : -1;
  if (a >= 0 && b >= 0) return t.slice(0, a) + block + t.slice(b + end.length);
  if (where === 'body') { const m = /<body[^>]*>/i.exec(t); if (m) return t.slice(0, m.index + m[0].length) + '\n' + block + t.slice(m.index + m[0].length); return block + '\n' + t; }
  return (t ? t.replace(/\s*$/, '') + '\n\n' : '') + block + '\n';
}
export function removeBlock(text, start, end) {
  const t = String(text || ''); const a = t.indexOf(start); const b = a >= 0 ? t.indexOf(end, a) : -1;
  return a >= 0 && b >= 0 ? (t.slice(0, a).replace(/\n$/, '') + t.slice(b + end.length)) : t;
}

// Do not introduce a missing stylesheet or reserve another project file
// when taking a board off the page.
export function pageRemoval(files) {
  const changes = [];
  for (const [path,start,end] of [['index.html',HTML_START,HTML_END],['style.css',CSS_START,CSS_END]]) {
    const current=files[path]?.text;
    if (!current) continue;
    const next=removeBlock(current,start,end);
    if (next!==current) changes.push([path,next]);
  }
  return changes;
}
