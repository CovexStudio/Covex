// designInspector.js. Pure writers for the Design and Assets inspector. Every change is plain
// CSS, HTML or SVG in the creator's own files, inside marked sections.
import { hexToRgb, rgbToHsl, fontFaceCss, isFontFile, FONT_STACKS } from './ideStyle.js';
import { readTokens, addToken, colorHex } from './ideTokens.js';
import { familyFromFile } from './fontConvert.js';
import { CANVAS_FILE, HTML_START, HTML_END, CSS_START, CSS_END, readCanvas, writeCanvas, canvasHtml, canvasCss, canvasSvg, putBlock, newItem, libraryItem } from './ideCanvas.js';
import { COVER_FILE, BLANK_COVER, COVER_W, COVER_H } from './coverCode.js';
import { COVER_TOKENS, CUSTOM_NAME, parseCoverValues } from '../../lib/platform/movingCover.js';

export const COVER_MARK = '<!-- covex-canvas -->';
export const SAFE = 0.06;

const hx = (n) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0');
export const rgbHex = ({ r, g, b }) => '#' + hx(r) + hx(g) + hx(b);
export function hslHex({ h, s, l }) {
  const S = Math.max(0, Math.min(100, s)) / 100; const L = Math.max(0, Math.min(100, l)) / 100;
  const a = S * Math.min(L, 1 - L);
  const f = (n) => { const k = (n + ((h % 360) + 360) % 360 / 30) % 12; return L - a * Math.max(-1, Math.min(k - 3, 9 - k, 1)); };
  return rgbHex({ r: f(0) * 255, g: f(8) * 255, b: f(4) * 255 });
}
export function hexHsv(hex) {
  const { r, g, b } = hexToRgb(hex); const R = r / 255, G = g / 255, B = b / 255;
  const max = Math.max(R, G, B), d = max - Math.min(R, G, B);
  let h = 0;
  if (d) h = max === R ? ((G - B) / d + 6) % 6 : max === G ? (B - R) / d + 2 : (R - G) / d + 4;
  return { h: h * 60, s: max ? d / max : 0, v: max };
}
export function hsvHex({ h, s, v }) {
  const f = (n) => { const k = (n + h / 60) % 6; return v - v * s * Math.max(0, Math.min(k, 4 - k, 1)); };
  return rgbHex({ r: f(5) * 255, g: f(3) * 255, b: f(1) * 255 });
}
function lum(hex) {
  const { r, g, b } = hexToRgb(hex);
  const c = (v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
  return 0.2126 * c(r) + 0.7152 * c(g) + 0.0722 * c(b);
}
export function ratio(a, b) { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); }
export function contrastLevels(r) {
  return [['AA normal', r >= 4.5], ['AA large', r >= 3], ['AAA normal', r >= 7]];
}
/** The nearest lightness of the text colour that reaches the wanted contrast. */
export function nearestPassing(fg, bg, want = 4.5) {
  if (ratio(fg, bg) >= want) return fg;
  const o = rgbToHsl(hexToRgb(fg));
  for (let d = 1; d <= 100; d += 1) {
    for (const l of [o.l + d, o.l - d]) {
      if (l < 0 || l > 100) continue;
      const c = hslHex({ ...o, l });
      if (ratio(c, bg) >= want) return c;
    }
  }
  return ratio('#ffffff', bg) >= ratio('#000000', bg) ? '#ffffff' : '#000000';
}
export function harmony(hex) {
  const o = rgbToHsl(hexToRgb(hex));
  return [['Neighbour', 30], ['Neighbour', -30], ['Opposite', 180], ['Triangle', 120], ['Triangle', -120]].map(([name, d]) => ({ name, hex: hslHex({ ...o, h: o.h + d }) }));
}

export function cssPath(files) {
  if (files['style.css'] && !files['style.css'].bytes) return 'style.css';
  return Object.keys(files).filter((p) => /\.css$/i.test(p) && !files[p]?.bytes).sort()[0] || 'style.css';
}
export function paletteOf(files) {
  const out = [];
  for (const [p, f] of Object.entries(files)) {
    if (!/\.css$/i.test(p) || typeof f?.text !== 'string') continue;
    for (const t of readTokens(f.text)) { const hex = colorHex(t.value); if (hex) out.push({ path: p, tok: t, hex }); }
  }
  return out;
}

/** Replaces or adds one marked CSS section. */
export function putSection(css, id, body) {
  const a = '/* covex-design:' + id + ':start */', b = '/* covex-design:' + id + ':end */';
  return putBlock(css, a, b, a + '\n' + body.trim() + '\n' + b, 'end');
}
export function readSection(css, id) {
  const a = '/* covex-design:' + id + ':start */', b = '/* covex-design:' + id + ':end */';
  const t = String(css || ''); const i = t.indexOf(a); const j = i >= 0 ? t.indexOf(b, i) : -1;
  return i >= 0 && j >= 0 ? t.slice(i + a.length, j).trim() : '';
}

export const OPEN_FONTS = [
  ['Inter', 'inter-400-900-latin.woff2', '400 900'],
  ['JetBrains Mono', 'jetbrains-mono-400-700-latin.woff2', '400 700'],
  ['Instrument Serif', 'instrument-serif-400-latin.woff2', '400'],
  ['Chakra Petch', 'chakra-petch-600-latin.woff2', '600'],
  ['Rock Salt', 'rock-salt-400-latin.woff2', '400'],
  ['Bungee', 'sites/bungee.woff2', '400'],
  ['Rubik', 'sites/rubik.woff2', '400 800'],
  ['Playfair Display', 'sites/playfair.woff2', '500 800'],
  ['Caveat', 'sites/caveat.woff2', '500 700'],
  ['Patrick Hand', 'sites/patrick-hand.woff2', '400'],
  ['IBM Plex Mono', 'sites/plex-mono-400.woff2', '400'],
  ['Space Grotesk', 'sites/space-grotesk.woff2', '400 700'],
  ['Cinzel', 'sites/cinzel.woff2', '500 800'],
].map(([family, file, weight]) => ({ family, url: '/fonts/' + file, weight, path: 'assets/fonts/' + family.toLowerCase().replace(/[^a-z0-9]+/g, '-') + '.woff2' }));

export function projectFonts(files) {
  return Object.keys(files).filter(isFontFile).sort().map((path) => {
    const known = OPEN_FONTS.find((f) => f.path === path);
    return { path, family: known ? known.family : familyFromFile(path), weight: known ? known.weight : '100 900' };
  });
}

export const ROLES = [
  ['headings', 'Headings', 'h1, h2, h3, h4', 700],
  ['body', 'Body', 'body', 400],
  ['labels', 'Labels and numbers', 'label, small, time, output, .label', 500],
  ['mono', 'Mono', 'code, pre, kbd, samp', 400],
];
export function defaultRoles() {
  return Object.fromEntries(ROLES.map(([id, , , weight]) => [id, { family: '', weight, fallback: id === 'mono' ? FONT_STACKS.find(([n]) => /Mono/.test(n))[1] : FONT_STACKS[0][1] }]));
}
export function typeScale(base, step) {
  return [-1, 0, 1, 2, 3].map((n) => Math.round(base * step ** n * 10) / 10);
}
export function typeCssFor({ roles, base, step, tabular, fonts, css = 'style.css' }) {
  const out = [];
  const used = new Set(Object.values(roles).map((r) => r.family).filter(Boolean));
  for (const f of fonts) if (used.has(f.family)) out.push(fontFaceCss({ family: f.family, file: f.path, weight: f.weight, cssPath: css }).trim());
  const scale = typeScale(base, step);
  const vars = scale.map((s, i) => '  --type-' + (i + 1) + ': ' + s + 'px;');
  for (const [id] of ROLES) {
    const r = roles[id];
    const stack = (r.family ? '"' + r.family.replace(/["\\;{}<>]/g, '') + '", ' : '') + r.fallback;
    vars.push('  --font-' + id + ': ' + stack + ';');
  }
  out.push(':root {\n' + vars.join('\n') + '\n}');
  for (const [id, , sel] of ROLES) {
    const r = roles[id];
    const extra = id === 'body' ? '\n  font-size: var(--type-2);' : '';
    out.push(sel + ' {\n  font-family: var(--font-' + id + ');\n  font-weight: ' + r.weight + ';' + extra + '\n}');
  }
  out.push('h1 { font-size: var(--type-5); }\nh2 { font-size: var(--type-4); }\nh3 { font-size: var(--type-3); }');
  if (tabular) out.push('time, output, [data-covex-value], [data-covex-countdown], .label, .amount {\n  font-variant-numeric: tabular-nums;\n}');
  return out.join('\n');
}

export function pageWords(html) {
  const body = String(html || '').replace(/<(script|style|head)[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/&[a-z#0-9]+;/gi, ' ').replace(/\s+/g, ' ').trim();
  return body.slice(0, 60) || 'Your page text';
}

/** Writes a changed canvas board the same way the canvas does. */
export function writeBoard(files, key, board) {
  const { doc, problem } = readCanvas(files[CANVAS_FILE]?.text);
  if (problem) return { changes: [], problem };
  const cur = files[COVER_FILE]?.text;
  if (key === 'cover' && cur != null && !cur.includes(COVER_MARK)) return { changes: [], problem: 'cover.svg was written by hand, so Studio leaves it as it is. Edit it in code or replace it from the canvas.' };
  const next = readCanvas(writeCanvas({ ...doc, boards: { ...doc.boards, [key]: board } })).doc;
  const changes = [[CANVAS_FILE, writeCanvas(next)]];
  if (key === 'page') {
    const pg = next.boards.page;
    const html = files['index.html']?.text || ''; const css = files['style.css']?.text || '';
    const fonts = Object.keys(files).filter((p) => p.startsWith('assets/') && isFontFile(p)).sort().map((p) => ({ path: p, family: familyFromFile(p) }))
      .filter((f) => pg.items.some((i) => i.type === 'text' && i.font.includes('"' + f.family + '"')));
    if (pg.items.length || html.includes(HTML_START)) {
      changes.push(['index.html', putBlock(html, HTML_START, HTML_END, canvasHtml(pg), 'body')]);
      changes.push(['style.css', putBlock(css, CSS_START, CSS_END, canvasCss(pg, fonts), 'end')]);
    }
  } else changes.push([COVER_FILE, keepCoverValues(cur, canvasSvg(next.boards.cover).replace(/(<svg[^>]*>)/, '$1' + COVER_MARK))]);
  return { changes, problem: '' };
}
export function boardOf(files, key) { return readCanvas(files[CANVAS_FILE]?.text).doc.boards[key]; }

export const PRIMITIVES = [['rect', 'Rectangle'], ['ellipse', 'Ellipse'], ['line', 'Line'], ['polygon', 'Polygon']];
const POLY = { 3: 'triangle', 4: 'diamond', 5: 'pentagon', 6: 'hexagon', 8: 'octagon' };
export function addShape(board, o) {
  const type = o.kind === 'polygon' ? 'rect' : o.kind;
  const spot = libraryItem(type, board);
  const size = Math.max(8, Math.round(Number(o.size) || 200));
  const item = newItem(type, board, {
    id: spot.id, x: spot.x, y: spot.y, w: size, h: type === 'line' ? Math.max(1, Number(o.strokeW) || 4) : size,
    fill: o.fill, fill2: o.gradient ? o.fill2 : '', angle: o.angle, gtype: o.gtype,
    stroke: o.stroke, strokeW: type === 'line' ? 0 : Number(o.strokeW) || 0,
    radius: o.kind === 'rect' ? Number(o.radius) || 0 : 0,
    mask: o.kind === 'polygon' ? (POLY[o.sides] || 'hexagon') : '',
    name: PRIMITIVES.find(([k]) => k === o.kind)?.[1] || '',
  });
  return { board: { ...board, items: [...board.items, item] }, item };
}

export function layoutCss({ selector, kind, columns, gap, align, justify }) {
  const sel = String(selector || '').replace(/[{};<>]/g, '').trim() || '.layout';
  const lines = kind === 'grid'
    ? ['display: grid;', 'grid: auto / repeat(' + Math.max(1, Math.min(12, Math.round(columns))) + ', minmax(0, 1fr));']
    : ['display: flex;', 'flex-wrap: wrap;', 'flex-direction: ' + (kind === 'column' ? 'column' : 'row') + ';'];
  lines.push('gap: ' + Math.max(0, Math.round(gap)) + 'px;', 'align-items: ' + align + ';', 'justify-content: ' + justify + ';');
  return sel + ' {\n  ' + lines.join('\n  ') + '\n}';
}
export function spacingCss() {
  return ':root {\n' + [1, 2, 3, 4, 6, 8].map((n) => '  --space-' + n + ': ' + n * 8 + 'px;').join('\n') + '\n}';
}

/** Text layers of the cover that cross the 6 percent safe area. */
export function outsideSafe(files) {
  const svg = files[COVER_FILE]?.text || '';
  if (svg.includes(COVER_MARK)) {
    const b = boardOf(files, 'cover');
    const mx = b.w * SAFE, my = b.h * SAFE;
    return b.items.filter((i) => i.type === 'text' && !i.hidden && (i.x < mx || i.y < my || i.x + i.w > b.w - mx || i.y + i.h > b.h - my)).map((i) => i.name || i.text.slice(0, 30));
  }
  const vb = /viewBox="\s*([-\d.]+)[\s,]+([-\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)/i.exec(svg);
  const [x0, y0, w, h] = vb ? vb.slice(1).map(Number) : [0, 0, COVER_W, COVER_H];
  const out = [];
  for (const m of svg.matchAll(/<text\b([^>]*)>([\s\S]*?)<\/text>/gi)) {
    const x = Number(/\sx="([-\d.]+)"/.exec(m[1])?.[1]); const y = Number(/\sy="([-\d.]+)"/.exec(m[1])?.[1]);
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    if (x < x0 + w * SAFE || x > x0 + w * (1 - SAFE) || y < y0 + h * SAFE || y > y0 + h * (1 - SAFE)) out.push(m[2].replace(/<[^>]+>/g, '').trim().slice(0, 30) || 'Text');
  }
  return out;
}

/** Adds a built in live value as a text layer on cover.svg. */
export function bindCover(svgText, name) {
  const svg = svgText || BLANK_COVER;
  if (!COVER_TOKENS.includes(name)) return { svg: svgText, problem: 'Pick a value first.' };
  if (!/<\/svg>\s*$/i.test(svg)) return { svg: svgText, problem: 'cover.svg needs a closing </svg>.' };
  const text = '<text x="' + COVER_W / 2 + '" y="' + COVER_H / 2 + '" text-anchor="middle" font-family="system-ui, sans-serif" font-size="96" font-weight="700" fill="#ffffff">{{' + name + '}}</text>';
  return { svg: svg.replace(/<\/svg>\s*$/i, () => '  ' + text + '\n</svg>\n'), name, problem: '' };
}

export function addPageBinding(html, snippet) {
  const t = String(html || '');
  const i = t.search(/<\/body>/i);
  return i >= 0 ? t.slice(0, i) + '  ' + snippet + '\n' + t.slice(i) : t + '\n' + snippet + '\n';
}

export function setRootToken(css, name, value) { return addToken(css, name, value); }

// CC-115: creator data on the cover. A named value with from "data:<source>.<field>" reads one of
// the event's data sources (covex-data.json) or a Covex chain feed, and {{name}} shows it on the cover.
const META_RE = /<metadata\b[^>]*>[\s\S]*?<\/metadata\s*>/gi;
const DATA_FIELD_RE = /^[A-Za-z][A-Za-z0-9_-]{0,31}$/;

/** The covex_values metadata element of a cover, or an empty string. */
export function coverValuesBlock(svg) {
  for (const m of String(svg || '').matchAll(META_RE)) if (m[0].includes('covex_values')) return m[0];
  return '';
}

/** Keeps the named cover values when the canvas writes cover.svg again. */
export function keepCoverValues(previous, next) {
  const block = coverValuesBlock(previous);
  const out = String(next || '');
  if (!block || out.includes('covex_values')) return next;
  return out.replace(/(<svg[^>]*>)/i, (all) => all + block);
}

/** Named values declared on a cover, as a list. */
export function coverValueList(svg) {
  const { defs } = parseCoverValues(svg);
  return Object.entries(defs).map(([name, d]) => ({ name, ...d }));
}

function valuesMetadata(defs) {
  const json = JSON.stringify({ covex_values: defs }).replace(/</g, '\\u003c');
  return '<metadata>' + json + '</metadata>';
}

function withDefs(svg, defs) {
  const block = coverValuesBlock(svg);
  const meta = Object.keys(defs).length ? valuesMetadata(defs) : '';
  if (block) return svg.replace(block, () => meta);
  if (!meta) return svg;
  return svg.replace(/(<svg[^>]*>)/i, (all) => all + meta);
}

/** Problem text for a cover value name and its data source, or an empty string. */
export function coverDataProblem({ name, source, field }) {
  const n = String(name || '');
  if (!CUSTOM_NAME.test(n)) return 'A value name is lowercase letters, digits or _, starting with a letter, at most 24 long.';
  if (COVER_TOKENS.includes(n)) return n + ' is already a built in value. Pick another name.';
  if (!DATA_FIELD_RE.test(String(source || ''))) return 'Pick a data source.';
  if (!DATA_FIELD_RE.test(String(field || ''))) return 'Pick a field of that source.';
  return '';
}

/**
 * Declares a named value fed by a data source on cover.svg and, when asked, adds {{name}} as text.
 * Returns { svg, problem }.
 */
export function putCoverDataValue(svgText, o, { addText = true } = {}) {
  const problem = coverDataProblem(o);
  if (problem) return { svg: svgText, problem };
  let svg = svgText || BLANK_COVER;
  if (!/<svg\b/i.test(svg) || !/<\/svg>\s*$/i.test(svg)) return { svg: svgText, problem: 'cover.svg needs an <svg> root and a closing </svg>.' };
  const parsed = parseCoverValues(svg);
  if (parsed.problem) return { svg: svgText, problem: parsed.problem };
  const defs = { ...parsed.defs };
  const format = ['number', 'int', 'kas', 'text'].includes(o.format) ? o.format : 'text';
  const def = { from: 'data:' + o.source + '.' + o.field, format };
  const dec = o.decimals === '' || o.decimals === undefined || o.decimals === null ? undefined : Number(o.decimals);
  if (dec !== undefined && format === 'number') {
    if (!(Number.isInteger(dec) && dec >= 0 && dec <= 8)) return { svg: svgText, problem: 'Decimals is 0 to 8.' };
    def.decimals = dec;
  }
  for (const k of ['prefix', 'suffix', 'fallback']) {
    const t = o[k] === undefined ? '' : String(o[k]);
    if (t.length > 24) return { svg: svgText, problem: 'Before, after and fallback text are up to 24 characters.' };
    if (t || k === 'fallback') def[k] = t;
  }
  if (!Object.prototype.hasOwnProperty.call(defs, o.name) && Object.keys(defs).length >= 12) return { svg: svgText, problem: 'At most 12 named values per cover.' };
  defs[o.name] = def;
  svg = withDefs(svg, defs);
  const token = new RegExp('\\{\\{\\s*' + o.name + '\\s*\\}\\}');
  if (addText && !token.test(svg)) {
    const text = '<text x="' + COVER_W / 2 + '" y="' + Math.round(COVER_H * 0.62) + '" text-anchor="middle" font-family="system-ui, sans-serif" font-size="96" font-weight="700" fill="#ffffff">{{' + o.name + '}}</text>';
    svg = svg.replace(/<\/svg>\s*$/i, () => '  ' + text + '\n</svg>\n');
  }
  const after = parseCoverValues(svg);
  if (after.problem) return { svg: svgText, problem: after.problem };
  return { svg, problem: '' };
}

/** Removes a named value and its {{name}} text from a hand written cover. */
export function dropCoverDataValue(svgText, name) {
  const svg = String(svgText || '');
  const parsed = parseCoverValues(svg);
  if (parsed.problem || !Object.prototype.hasOwnProperty.call(parsed.defs, name)) return { svg: svgText, problem: parsed.problem || '' };
  const defs = { ...parsed.defs };
  delete defs[name];
  let out = withDefs(svg, defs);
  out = out.replace(new RegExp('[ \\t]*<text\\b[^>]*>(?:(?!<\\/text>)[\\s\\S])*?\\{\\{\\s*' + name + '\\s*\\}\\}[\\s\\S]*?<\\/text\\s*>\\n?', 'g'), '');
  return { svg: out, problem: '' };
}
