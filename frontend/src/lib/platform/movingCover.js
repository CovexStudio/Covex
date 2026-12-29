// movingCover.js. A Studio event's card image may be a moving SVG: shapes drawn and
// animated with CSS or SMIL, nothing loaded from elsewhere and no script. Covex shows it as an
// image, so no code in it ever runs, and fills the live tokens from the event's own coins:
//   {{pot}}   KAS locked in the event's unspent coins, for example "12.5 KAS"
//   {{open}}  instances in an open phase      {{live}}  instances in a live phase
//   {{done}}  instances in a done phase       {{coins}} unspent coins of the event
// A creator can add live values of their own. The cover carries its own definitions in a
// <metadata> block, one JSON object with a "covex_values" key, for example:
// {"covex_values":{"total":{"from":"field:units","contract":"Counter","op":"sum","scale":"100000000","format":"kas"}}}
// and then writes {{total}} anywhere in the SVG text. Each value is read from the event's own unspent coins:
// from "value" (the coin's KAS in sompi) or "field:<name>" (a number in the coin's declared state)
//   contract  only coins of this contract (optional)      op  sum, max, min, first, last or count (default sum)
//   scale   multiply the result by this whole number      offset  add this whole number (may be negative)
//   format  kas ("12.5 KAS"), int ("1,200") or text (the plain number, default)
// A value that cannot be read shows as 0. Nothing here runs code and nothing leaves the page.
// Live data: from "data:<source>.<field>" shows a field of one of the event's data
// sources (covex-data.json), with format number, int, kas or text, and optional decimals, prefix,
// suffix and fallback (shown while the value is missing or stale). Information only; the covenant
// settles itself.
// With prefers-reduced-motion the animation is taken out and the first frame stays.
// The same rules as the server's automated review (platform.rs review_svg) give the creator the
// answer before deploying.
import { kasText, stateOf } from './kindView.js';
import { instanceAmount } from './eventCoins.js';
import { uint64 } from '../exactUint.js';

export const SVG_COVER_TYPE = 'image/svg+xml';
export const SVG_COVER_MAX = 256 * 1024;
export const COVER_TOKENS = ['pot', 'open', 'live', 'done', 'coins'];
export const CUSTOM_NAME = /^[a-z][a-z0-9_]{0,23}$/;
export const COVER_OPS = ['sum', 'max', 'min', 'first', 'last', 'count'];
export const COVER_FORMATS = ['kas', 'int', 'text', 'number'];
const DATA_FROM = /^data:([A-Za-z][A-Za-z0-9_-]{0,31})\.([A-Za-z][A-Za-z0-9_-]{0,31})$/;
const MAX_CUSTOM = 12;

const ELEMENTS = new Set([
  'svg', 'g', 'defs', 'symbol', 'use', 'path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon',
  'text', 'tspan', 'textpath', 'lineargradient', 'radialgradient', 'stop', 'clippath', 'mask', 'pattern', 'marker',
  'filter', 'fegaussianblur', 'fecolormatrix', 'feoffset', 'femerge', 'femergenode', 'feblend', 'fecomposite',
  'feflood', 'feturbulence', 'fedisplacementmap', 'femorphology', 'fecomponenttransfer', 'fefuncr', 'fefuncg',
  'fefuncb', 'fefunca', 'fedropshadow', 'fespecularlighting', 'fediffuselighting', 'fepointlight', 'fedistantlight',
  'style', 'title', 'desc', 'animate', 'animatetransform', 'animatemotion', 'set', 'mpath', 'metadata',
]);

export const isSvgCover = (c) => String(c?.type || '').toLowerCase() === SVG_COVER_TYPE;

/** The viewBox width and height of the root svg, or null. */
export function svgViewBox(text) {
  const m = /<svg\b[^>]*>/i.exec(String(text || ''));
  if (!m) return null;
  const vb = /\bviewBox\s*=\s*(["'])([^"']*)\1/i.exec(m[0]);
  if (!vb) return null;
  const n = vb[2].split(/[\s,]+/).filter(Boolean).map(Number);
  if (n.length !== 4 || !(n[2] > 0 && n[3] > 0)) return null;
  return { width: n[2], height: n[3] };
}

/** '' when the SVG passes the review, else the reason in plain words. */
export function svgCoverProblem(text, size = new TextEncoder().encode(String(text || '')).length) {
  const s = String(text || '');
  if (!s || !size || size > SVG_COVER_MAX) return `A moving card image (SVG) is at most ${SVG_COVER_MAX / 1024} KB.`;
  if (s.includes('\u0000')) return 'The SVG holds a NUL byte.';
  const lc = s.toLowerCase();
  const bare = lc.split('http://www.w3.org/2000/svg').join('').split('http://www.w3.org/1999/xlink').join('');
  for (const bad of ['<!doctype', '<!entity', 'javascript:', 'vbscript:', 'data:', '@import', 'expression(', '<?xml-stylesheet', '://']) {
    if (bare.includes(bad)) return `The SVG may not contain ${bad}. It draws only from its own shapes, with nothing loaded from elsewhere.`;
  }
  for (const m of bare.matchAll(/url\(\s*["']?\s*(.)/g)) if (m[1] !== '#') return 'A url( in the SVG must point to an id inside it (#name).';
  let first = '';
  const scan = lc.replace(/<!--[\s\S]*?-->/g, '').replace(/<!\[cdata\[[\s\S]*?\]\]>/g, '').replace(/^\s*<\?xml[\s\S]*?\?>/, '');
  for (const m of scan.matchAll(/<(\/?)([a-z0-9:_-]*)/g)) {
    if (!m[2]) return 'The SVG has a stray < character; write it as &lt;.';
    const local = m[2].split(':').pop();
    if (!ELEMENTS.has(local)) return `The SVG element <${m[2]}> is not allowed. Shapes, text, gradients, filters, style and animation are.`;
    if (!m[1] && !first) first = local;
  }
  if (/<[^>]*[\s/]on[a-z]+\s*=/.test(scan)) return 'Event handler attributes (on...) are not allowed in an SVG card image.';
  for (const m of scan.matchAll(/<[^>]*?[\s](?:xlink:)?href\s*=\s*["']?\s*(.)/g)) if (m[1] !== '#') return 'An href in the SVG must point to an id inside it (#name).';
  if (first !== 'svg') return 'The file is not an SVG: its first element must be <svg>.';
  const vb = svgViewBox(s);
  if (!vb) return 'The SVG needs a viewBox, for example viewBox="0 0 1200 630".';
  if (vb.width < vb.height || vb.width > vb.height * 3) return `A card image is wider than tall and at most 3 times as wide; this viewBox is ${vb.width} by ${vb.height}. 1600 by 1000 fills the card exactly.`;
  return coverValuesProblem(s);
}

/** The covex_values definitions of an SVG: { defs, problem }. defs is {} when there are none. */
export function parseCoverValues(text) {
  const defs = {};
  for (const m of String(text || '').matchAll(/<metadata\b[^>]*>([\s\S]*?)<\/metadata\s*>/gi)) {
    const raw = m[1].replace(/^\s*<!\[CDATA\[/, '').replace(/\]\]>\s*$/, '').trim();
    if (!raw.includes('covex_values')) continue;
    let j;
    try { j = JSON.parse(raw); } catch { return { defs: {}, problem: 'The covex_values block in the SVG is not valid JSON.' }; }
    const cv = j && j.covex_values;
    if (!cv || typeof cv !== 'object' || Array.isArray(cv)) return { defs: {}, problem: 'covex_values must be an object of named values.' };
    const names = Object.keys(cv);
    if (names.length > MAX_CUSTOM) return { defs: {}, problem: `At most ${MAX_CUSTOM} named values per cover.` };
    for (const name of names) {
      const d = cv[name];
      if (!CUSTOM_NAME.test(name)) return { defs: {}, problem: `Value name "${name}" must be lowercase letters, digits or _, starting with a letter, at most 24 long.` };
      if (COVER_TOKENS.includes(name)) return { defs: {}, problem: `"${name}" is already a built in value; pick another name.` };
      if (!d || typeof d !== 'object') return { defs: {}, problem: `Value "${name}" needs an object with at least "from".` };
      const from = String(d.from || '');
      if (from !== 'value' && !/^field:[A-Za-z_][A-Za-z0-9_]*$/.test(from) && !DATA_FROM.test(from)) return { defs: {}, problem: `Value "${name}": from must be "value", "field:<state field name>" or "data:<source>.<field>".` };
      if (DATA_FROM.test(from)) {
        const format = d.format === undefined ? 'text' : String(d.format);
        if (!['number', 'int', 'kas', 'text'].includes(format)) return { defs: {}, problem: `Value "${name}": format must be number, int, kas or text.` };
        if (d.decimals !== undefined && !(Number.isInteger(d.decimals) && d.decimals >= 0 && d.decimals <= 8)) return { defs: {}, problem: `Value "${name}": decimals is 0 to 8.` };
        for (const k of ['prefix', 'suffix', 'fallback']) if (d[k] !== undefined && (typeof d[k] !== 'string' || d[k].length > 24)) return { defs: {}, problem: `Value "${name}": ${k} is text up to 24 characters.` };
        defs[name] = { from, format, decimals: d.decimals, prefix: d.prefix || '', suffix: d.suffix || '', fallback: d.fallback === undefined ? '' : d.fallback };
        continue;
      }
      const op = d.op === undefined ? 'sum' : String(d.op);
      if (!COVER_OPS.includes(op)) return { defs: {}, problem: `Value "${name}": op must be one of ${COVER_OPS.join(', ')}.` };
      const format = d.format === undefined ? 'text' : String(d.format);
      if (!COVER_FORMATS.includes(format)) return { defs: {}, problem: `Value "${name}": format must be kas, int or text.` };
      for (const k of ['scale', 'offset']) if (d[k] !== undefined && !/^-?\d{1,24}$/.test(String(d[k]))) return { defs: {}, problem: `Value "${name}": ${k} must be a whole number.` };
      if (d.contract !== undefined && !/^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(String(d.contract))) return { defs: {}, problem: `Value "${name}": contract must be a contract name.` };
      defs[name] = { from, op, format, scale: d.scale === undefined ? '1' : String(d.scale), offset: d.offset === undefined ? '0' : String(d.offset), contract: d.contract === undefined ? '' : String(d.contract) };
    }
  }
  return { defs, problem: '' };
}
export function coverValuesProblem(text) { return parseCoverValues(text).problem; }

const big = (v) => { try { return typeof v === 'bigint' ? v : BigInt(String(v)); } catch { return null; } };

/** One named value from the event's unspent coins. */
export function computeCoverValue(def, project, instances, data = null) {
  const dm = DATA_FROM.exec(def.from || '');
  if (dm) return dataCoverValue(def, data?.[dm[1]], dm[2]);
  const nums = [];
  let count = 0;
  for (const inst of instances || []) {
    if (!inst || inst.unspent === false) continue;
    if (def.contract && inst.contract !== def.contract) continue;
    count += 1;
    let v;
    if (def.from === 'value') {
      v = instanceAmount(inst);
      if (def.op !== 'count' && (inst.unspent_from || v === null)) return 'Unavailable';
    } else { const st = stateOf(project, inst); v = st ? big(st[def.from.slice(6)]) : null; }
    if (v !== null) nums.push(v);
  }
  let r = 0n;
  if (def.op === 'count') r = BigInt(count);
  else if (nums.length) {
    if (def.op === 'sum') r = nums.reduce((a, b) => a + b, 0n);
    else if (def.op === 'max') r = nums.reduce((a, b) => (b > a ? b : a));
    else if (def.op === 'min') r = nums.reduce((a, b) => (b < a ? b : a));
    else if (def.op === 'first') r = nums[0];
    else r = nums[nums.length - 1];
  }
  r = r * BigInt(def.scale) + BigInt(def.offset);
  if (r < 0n) r = 0n;
  if (def.format === 'kas') return kasText(r) || '0 KAS';
  if (def.format === 'int') return r.toLocaleString('en-US');
  return r.toString();
}

/** A data field as cover text. Missing or stale values show the fallback. */
export function dataCoverValue(def, src, field) {
  const v = src && src.fields ? src.fields[field] : undefined;
  if (v === undefined || v === null || src.stale) return def.fallback ?? '';
  let t;
  if (def.format === 'text') t = typeof v === 'object' ? JSON.stringify(v) : String(v);
  else if (def.format === 'kas') { try { t = kasText(BigInt(String(v).split('.')[0])) || '0 KAS'; } catch { return def.fallback ?? ''; } }
  else {
    const n = Number(v);
    if (!Number.isFinite(n)) return def.fallback ?? '';
    const dec = def.format === 'int' ? 0 : def.decimals;
    t = n.toLocaleString('en-US', dec === undefined ? {} : { minimumFractionDigits: dec, maximumFractionDigits: dec });
  }
  return `${def.prefix || ''}${t}${def.suffix || ''}`.slice(0, 80);
}

/** True when a cover shows values from the event's data sources. */
export function coverUsesData(svgText) {
  return Object.values(parseCoverValues(svgText).defs).some((d) => DATA_FROM.test(d.from));
}

/** Every named value a cover declares, read from the row's own coins. */
export function customCoverValues(svgText, row) {
  const { defs } = parseCoverValues(svgText);
  const out = {};
  for (const [name, def] of Object.entries(defs)) out[name] = computeCoverValue(def, row?.project, row?.instances, row?.data);
  return out;
}

/** Sample numbers for the Studio preview: every named value shows a plausible figure. */
export function sampleCoverValues(svgText) {
  const { defs } = parseCoverValues(svgText);
  const out = {};
  for (const [name, def] of Object.entries(defs)) out[name] = DATA_FROM.test(def.from) ? `${def.prefix || ''}${def.format === 'kas' ? '12.5 KAS' : def.format === 'int' ? '1,200' : def.format === 'number' ? (12.3456).toFixed(def.decimals ?? 2) : 'text'}${def.suffix || ''}` : def.format === 'kas' ? '12.5 KAS' : def.format === 'int' ? '1,200' : '12';
  return out;
}

const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/** Put the live values in: {{name}} becomes the escaped value, an unknown token becomes nothing. */
export function fillCoverTokens(svg, values = {}) {
  return String(svg || '').replace(/\{\{\s*([a-z_][a-z0-9_]*)\s*\}\}/gi, (_, k) => {
    const key = k.toLowerCase();
    return COVER_TOKENS.includes(key) || (CUSTOM_NAME.test(key) && Object.prototype.hasOwnProperty.call(values, key)) ? esc(values[key] ?? '') : '';
  });
}

/** The first frame only: animation elements out, CSS animation and transition off. */
export function stillCover(svg) {
  const s = String(svg || '')
    .replace(/<(animate|animateTransform|animateMotion|set)\b[^>]*\/>/gi, '')
    .replace(/<(animate|animateTransform|animateMotion|set)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '');
  return s.replace(/(<svg\b[^>]*>)/i, '$1<style>*{animation:none!important;transition:none!important}</style>');
}

export const coverDataUrl = (svg) => `data:${SVG_COVER_TYPE};charset=utf-8,${encodeURIComponent(String(svg || ''))}`;

/** The live values of an Explore row (creatorEventRow). */
export function coverTokenValues(row, svgText = '') {
  const total = uint64(row?.sompi);
  if (total === null || row.coinsUnread || row.snapshot?.problem) return {pot:'Unavailable',open:'-',live:'-',done:'-',coins:'-'};
  const c = row?.counts || {};
  const coins = (row?.instances || []).filter((i) => i && i.unspent !== false).length;
  const pot = kasText(total);
  const own = svgText ? customCoverValues(svgText, row) : {};
  return { ...own, pot, open: String(c.open || 0), live: String(c.live || 0), done: String(c.done || 0), coins: String(coins) };
}

export const prefersReducedMotion = () => {
  try { return !!globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches; } catch { return false; }
};

/** The image the card shows: tokens filled, still when the reader asked for less motion. */
export function renderCover(svg, values, { reduced = false } = {}) {
  return coverDataUrl(renderCoverSvg(svg, values, { reduced }));
}

/** The same cover as SVG text, for drawing it as a vector at the screen's full resolution (VectorCover). */
export function renderCoverSvg(svg, values, { reduced = false } = {}) {
  const filled = fillCoverTokens(svg, values);
  return reduced ? stillCover(filled) : filled;
}

const cache = new Map();
// cc92: the SVG text that has arrived, readable at once, so a card that mounts after
// the cover was read draws the real cover on its first paint instead of the Covex art.
const ready = new Map();
const READY_MAX = 64;
/** The SVG text at url if it has already been read, else ''. */
export function peekSvgCover(url) {
  return (url && ready.get(url)) || '';
}
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
async function readSvgCover(url, fetchImpl) {
  // A failed read (a busy moment, a dropped mobile connection) is tried again, so a card does not
  // stay without its cover after one bad answer.
  for (const ms of [0, 700, 2000, 5000]) {
    if (ms) await sleep(ms);
    try {
      const r = await fetchImpl(url, { headers: { accept: SVG_COVER_TYPE } });
      const t = r.ok ? await r.text() : '';
      if (t && !svgCoverProblem(t)) return t;
      if (r.ok && t) return ''; // the file itself does not pass: reading it again gives the same file
    } catch { /* try again */ }
  }
  return '';
}
/** The SVG text at url, read once per page. */
export function loadSvgCover(url, fetchImpl = globalThis.fetch) {
  if (!url) return Promise.resolve('');
  if (!cache.has(url)) {
    const p = readSvgCover(url, fetchImpl);
    p.then((t) => {
      if (!t) { cache.delete(url); return; }
      if (ready.size >= READY_MAX) ready.delete(ready.keys().next().value);
      ready.set(url, t);
    });
    cache.set(url, p);
  }
  return cache.get(url);
}
/** Explore batch: an SVG cover that came inside the Explore covers answer, so no card reads it again. */
export function primeSvgCover(url, text) {
  if (!url || !text || svgCoverProblem(text)) return false;
  if (ready.size >= READY_MAX) ready.delete(ready.keys().next().value);
  ready.set(url, text);
  cache.set(url, Promise.resolve(text));
  return true;
}

/**
 * cc92: start reading the covers of the listed events as soon as the list is known,
 * before the cards are drawn, so each card shows its real cover from the start. covers: [{ url, svg }].
 */
export function prefetchCovers(covers) {
  for (const c of covers || []) {
    if (!c || !c.url) continue;
    if (c.svg) { loadSvgCover(c.url); continue; }
    try { const img = new globalThis.Image(); img.decoding = 'async'; img.src = c.url; } catch { /* no Image here */ }
  }
}
