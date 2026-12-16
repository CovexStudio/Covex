// ideCanvas.js. Studio Canvas: free placement design tools in the spirit of Figma, Framer,
// Webflow and Penpot. The creator's design lives in covex-canvas.json. Studio writes it out as plain
// HTML and CSS between markers in index.html and style.css, and as cover.svg for the cover. Nothing is
// preset: every board starts empty.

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
  ['cover', 'Cover 1600 by 900', 1600, 900],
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
  const s = kind === 'cover' ? [1600, 900] : [1440, 900];
  return { w: s[0], h: s[1], bg: { color: '#05070a', color2: '', angle: 135, image: '', fit: 'cover' }, space: 0, items: [] };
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
  if (type === 'image' || type === 'video') Object.assign(o, { src: /^assets\/[A-Za-z0-9._/-]+$/.test(String(it?.src || '')) ? it.src : '', fit: it?.fit === 'contain' ? 'contain' : 'cover', alt: String(it?.alt || '').slice(0, 200) });
  return o;
}
function cleanBoard(b, kind) {
  const e = emptyBoard(kind);
  const bg = b?.bg || {};
  return {
    w: clamp(Math.round(num(b?.w, e.w)), 100, 4000), h: clamp(Math.round(num(b?.h, e.h)), 100, 8000),
    bg: { color: color(bg.color, e.bg.color), color2: color(bg.color2, ''), angle: num(bg.angle, 135), image: /^assets\/[A-Za-z0-9._/-]+$/.test(String(bg.image || '')) ? bg.image : '', fit: bg.fit === 'contain' ? 'contain' : 'cover' },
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
export function duplicate(items, ids, dx = 24, dy = 24) {
  const out = [...items]; const fresh = [];
  for (const i of items) if (ids.includes(i.id)) { const c = { ...i, id: newId([...out, ...fresh]), x: i.x + dx, y: i.y + dy, name: i.name ? i.name + ' copy' : '' }; fresh.push(c); }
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
const rgba = (hex, a) => 'rgba(' + parseInt(hex.slice(1, 3), 16) + ', ' + parseInt(hex.slice(3, 5), 16) + ', ' + parseInt(hex.slice(5, 7), 16) + ', ' + a + ')';
const paint = (c1, c2, angle) => (c1 && c2 ? 'linear-gradient(' + num(angle, 135) + 'deg, ' + c1 + ', ' + c2 + ')' : c1 || 'transparent');

export function canvasHtml(board) {
  const kids = board.items.filter((i) => !i.hidden).map((i) => {
    const cls = 'cvx-c cvx-c-' + i.id;
    let el;
    if (i.type === 'text') el = '<div class="' + cls + '"><span>' + esc(i.text).replace(/\n/g, '<br>') + '</span></div>';
    else if (i.type === 'image') el = i.src ? '<img class="' + cls + '" src="' + esc(i.src) + '" alt="' + esc(i.alt || '') + '" loading="lazy" decoding="async">' : '';
    else if (i.type === 'video') el = i.src ? '<video class="' + cls + '" src="' + esc(i.src) + '" autoplay muted loop playsinline></video>' : '';
    else el = '<div class="' + cls + '" aria-hidden="true"></div>';
    if (el && i.link) el = '<a class="cvx-c-link" href="' + esc(i.link) + '">' + el + '</a>';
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
  if (bg.color2) layers.push('linear-gradient(' + bg.angle + 'deg, ' + bg.color + ', ' + bg.color2 + ')');
  L.push('.cvx-canvas { position: relative; width: 100%; max-width: ' + W + 'px; aspect-ratio: ' + W + ' / ' + H + '; margin: ' + (board.space ? board.space + 'px auto' : '0 auto') + '; container-type: inline-size; overflow: hidden; background: ' + (layers.length ? layers.join(', ') + ', ' : '') + bg.color + '; }');
  L.push('.cvx-canvas .cvx-c { position: absolute; box-sizing: border-box; margin: 0; }');
  L.push('.cvx-canvas .cvx-c-link { display: contents; }');
  board.items.forEach((i, z) => {
    if (i.hidden) return;
    const d = ['left: ' + pct(i.x, W), 'top: ' + pct(i.y, H), 'width: ' + pct(i.w, W), 'height: ' + pct(i.h, H), 'z-index: ' + (z + 1)];
    if (i.r) d.push('transform: rotate(' + i.r + 'deg)');
    if (i.opacity < 1) d.push('opacity: ' + i.opacity);
    if (i.type !== 'text' || i.fill) { if (i.type !== 'image' && i.type !== 'video') d.push('background: ' + paint(i.fill, i.fill2, i.angle)); }
    if (i.strokeW) d.push('border: ' + cq(i.strokeW, W) + ' solid ' + i.stroke);
    if (i.type === 'ellipse') d.push('border-radius: 50%'); else if (i.radius) d.push('border-radius: ' + cq(i.radius, W));
    if (i.shadow) d.push('box-shadow: 0 ' + cq(i.shadow / 3, W) + ' ' + cq(i.shadow, W) + ' ' + rgba(i.shadowColor, 0.45));
    if (i.blur) d.push('filter: blur(' + cq(i.blur, W) + ')');
    if (i.pad) d.push('padding: ' + cq(i.pad, W));
    if (i.type === 'image' || i.type === 'video') d.push('object-fit: ' + i.fit, 'display: block');
    if (i.type === 'text') {
      d.push('display: flex', 'flex-direction: column', 'justify-content: ' + ({ top: 'flex-start', middle: 'center', bottom: 'flex-end' }[i.valign]), 'font-family: ' + i.font, 'font-size: ' + cq(i.size, W), 'font-weight: ' + i.weight, 'line-height: ' + i.lh, 'color: ' + i.color, 'text-align: ' + i.align, 'white-space: pre-wrap', 'overflow-wrap: anywhere');
      if (i.ls) d.push('letter-spacing: ' + cq(i.ls, W));
      if (i.italic) d.push('font-style: italic');
      if (i.upper) d.push('text-transform: uppercase');
      if (i.underline) d.push('text-decoration: underline');
    }
    L.push('.cvx-canvas .cvx-c-' + i.id + ' { ' + d.join('; ') + '; }');
  });
  L.push('@media (prefers-reduced-motion: reduce) { .cvx-canvas video { animation: none; } }');
  L.push(CSS_END);
  return L.join('\n');
}

export function canvasSvg(board) {
  const W = board.w; const H = board.h; const bg = board.bg;
  const defs = []; const out = [];
  if (bg.color2) { defs.push('<linearGradient id="cvx-bg" gradientTransform="rotate(' + (bg.angle - 90) + ' 0.5 0.5)"><stop offset="0" stop-color="' + bg.color + '"/><stop offset="1" stop-color="' + bg.color2 + '"/></linearGradient>'); }
  out.push('<rect width="' + W + '" height="' + H + '" fill="' + (bg.color2 ? 'url(#cvx-bg)' : bg.color) + '"/>');
  if (bg.image) out.push('<image href="' + esc(bg.image) + '" width="' + W + '" height="' + H + '" preserveAspectRatio="' + (bg.fit === 'contain' ? 'xMidYMid meet' : 'xMidYMid slice') + '"/>');
  for (const i of board.items) {
    if (i.hidden || i.type === 'video') continue;
    const tf = i.r ? ' transform="rotate(' + i.r + ' ' + (i.x + i.w / 2) + ' ' + (i.y + i.h / 2) + ')"' : '';
    const op = i.opacity < 1 ? ' opacity="' + i.opacity + '"' : '';
    let fill = i.fill || 'none';
    if (i.fill && i.fill2) { defs.push('<linearGradient id="g-' + i.id + '" gradientTransform="rotate(' + (i.angle - 90) + ' 0.5 0.5)"><stop offset="0" stop-color="' + i.fill + '"/><stop offset="1" stop-color="' + i.fill2 + '"/></linearGradient>'); fill = 'url(#g-' + i.id + ')'; }
    const st = i.strokeW ? ' stroke="' + i.stroke + '" stroke-width="' + i.strokeW + '"' : '';
    let flt = '';
    if (i.shadow) { defs.push('<filter id="s-' + i.id + '" x="-50%" y="-50%" width="200%" height="200%"><feDropShadow dx="0" dy="' + (i.shadow / 3) + '" stdDeviation="' + (i.shadow / 2) + '" flood-color="' + i.shadowColor + '" flood-opacity="0.45"/></filter>'); flt = ' filter="url(#s-' + i.id + ')"'; }
    const g = (s) => out.push('<g' + tf + op + flt + '>' + s + '</g>');
    if (i.type === 'ellipse') g('<ellipse cx="' + (i.x + i.w / 2) + '" cy="' + (i.y + i.h / 2) + '" rx="' + i.w / 2 + '" ry="' + i.h / 2 + '" fill="' + fill + '"' + st + '/>');
    else if (i.type === 'image') { if (i.src) g('<image href="' + esc(i.src) + '" x="' + i.x + '" y="' + i.y + '" width="' + i.w + '" height="' + i.h + '" preserveAspectRatio="' + (i.fit === 'contain' ? 'xMidYMid meet' : 'xMidYMid slice') + '"/>'); }
    else if (i.type === 'text') {
      const lines = String(i.text).split('\n');
      const ax = i.align === 'center' ? i.x + i.w / 2 : i.align === 'right' ? i.x + i.w : i.x;
      const anchor = i.align === 'center' ? 'middle' : i.align === 'right' ? 'end' : 'start';
      const lh = i.size * i.lh; const block = lh * lines.length;
      const y0 = i.valign === 'middle' ? i.y + (i.h - block) / 2 : i.valign === 'bottom' ? i.y + i.h - block : i.y;
      const bgBox = i.fill ? '<rect x="' + i.x + '" y="' + i.y + '" width="' + i.w + '" height="' + i.h + '" rx="' + i.radius + '" fill="' + fill + '"/>' : '';
      const spans = lines.map((l, k) => '<tspan x="' + ax + '" y="' + (y0 + lh * k + (lh - i.size) / 2 + i.size * 0.8) + '">' + esc(i.upper ? l.toUpperCase() : l) + '</tspan>').join('');
      g(bgBox + '<text font-family="' + esc(i.font) + '" font-size="' + i.size + '" font-weight="' + i.weight + '"' + (i.italic ? ' font-style="italic"' : '') + (i.ls ? ' letter-spacing="' + i.ls + '"' : '') + (i.underline ? ' text-decoration="underline"' : '') + ' fill="' + i.color + '" text-anchor="' + anchor + '">' + spans + '</text>');
    } else g('<rect x="' + i.x + '" y="' + i.y + '" width="' + i.w + '" height="' + i.h + '" rx="' + Math.min(i.radius, i.w / 2, i.h / 2) + '" fill="' + fill + '"' + st + '/>');
  }
  return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + W + ' ' + H + '" width="' + W + '" height="' + H + '">\n' + (defs.length ? '<defs>' + defs.join('') + '</defs>\n' : '') + out.join('\n') + '\n</svg>\n';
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
