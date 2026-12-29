// cardFrame.js. A creator's custom card runs in Covex's sealed creator frame
// (/creator-frame.html): sandbox allow-scripts without allow-same-origin, its own policy with no
// network (connect-src 'none') and no forms, and the frame takes no pointer events, so the Covex
// button on top always gets the click. If the card tries to move its frame elsewhere, the card is
// replaced by Covex art. With prefers-reduced-motion the card shows as a still, script free frame.
// The card reads its event through a read only API that Covex hands in by postMessage:
//   covexCard.on(fn)  fn(data) now and on every update     covexCard.data  the latest data
// data = { event: { id, name, line }, locked, assets: [{ symbol, decimals, amount, text }],
// counts: { open, live, done }, coins, instances: [{ contract, covenant_id, txid, index,
//          value, state_hex, unspent }], tier, reducedMotion, buttonZone }
// Text tokens are filled before the card starts: {{locked}} (also {{pot}}) {{open}} {{live}} {{done}} {{coins}}
// {{name}} {{line}} {{tier}}.
// Runtime stream (gap audit 2026-12-10, G5): {{site}} is the folder of the event's live site files,
// so a card can load graphics libraries (three.js, PixiJS, p5, regl), its own modules, images and
// fonts from them: <script type="module" src="{{site}}/cover/main.js">. The frame still has no
// network beyond those same-origin files and cannot leave the card.
import { instanceAmount } from './eventCoins.js';
import { uint64 } from '../exactUint.js';
import { kasText } from './kindView.js';
import { apiUrl } from '../apiBase.js';
import { CARD_BUTTON_ZONE } from './cardStyle.js';

export const CARD_TOKENS = ['locked', 'pot', 'open', 'live', 'done', 'coins', 'name', 'line', 'tier', 'site', 'kit'];
/** The largest document the sealed frame installs (public/creator-frame.html MAX_DOCUMENT_BYTES). */
export const CARD_FRAME_MAX = 1_500_000;
export const CARD_FRAME_SRC = '/creator-frame.html';
/** {{kit}}/gfx.js is the one Covex file a card may load besides its own site files: the graphics kit. */
export const CARD_KIT_FOLDER = '/site-sdk';

const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/** Put the token values in (escaped); an unknown token becomes nothing. */
export function fillCardTokens(html, values = {}) {
  return String(html ?? '')
    // {{data.<source>.<field>}} is a field of one of the event's data sources.
    .replace(/\{\{\s*data\.([A-Za-z][A-Za-z0-9_-]{0,31})\.([A-Za-z][A-Za-z0-9_-]{0,31})\s*\}\}/g, (_, src, f) => {
      const source = values.data?.[src];
      if (source?.stale || source?.ok === false) return '';
      const v = source?.fields?.[f];
      return v === undefined || v === null ? '' : esc(typeof v === 'object' ? JSON.stringify(v) : String(v));
    })
    .replace(/\{\{\s*([a-z]+)\s*\}\}/gi, (_, k) => (CARD_TOKENS.includes(k.toLowerCase()) ? esc(values[k.toLowerCase()] ?? '') : ''));
}

/** True when a card's code reads the event's data sources ({{data.x.y}} or covexCard data). */
export const cardUsesData = (html) => /\{\{\s*data\.|\bd\.data\b|\.data\[|\.data\./.test(String(html || ''));

/** The read only data a card gets, from an Explore row (creatorEventRow) and the tier text. */
export function cardData(row, { tier = 'Free', reducedMotion = false } = {}) {
  const p = row?.project || {};
  const insts = (row?.instances || []).filter(Boolean);
  const live = insts.filter((i) => i.unspent !== false);
  let stale = !!(row?.coinsUnread || row?.snapshot?.problem);
  let sompi = 0n;
  for (const i of live) {
    const value = instanceAmount(i);
    if (i.unspent_from || value === null) { stale = true; break; }
    sompi += value;
  }
  // The full observed balance includes child coins. Retain decimal strings
  // exactly, including values larger than Number.MAX_SAFE_INTEGER.
  if (row?.sompi != null) {
    const all = uint64(row.sompi);
    if (all === null) stale = true;
    else if (all > sompi) sompi = all;
  }
  const locked = stale ? 'Unavailable' : kasText(sompi);
  const childCoins = Math.max(0, Math.floor(Number(row?.child_coins) || 0));
  const c = row?.counts || {};
  return {
    event: { id: String(p.id || ''), name: String(p.record?.name || p.record?.kind?.title || ''), line: String(p.record?.summary || '') },
    stale, locked,
    assets: [{ symbol: 'KAS', decimals: 8, amount: stale ? null : sompi.toString(), text: locked }],
    counts: stale ? { open: null, live: null, done: null } : { open: Number(c.open || 0), live: Number(c.live || 0), done: Number(c.done || 0) },
    coins: stale ? null : live.length + childCoins + Math.max(0, Math.floor(Number(row?.extra_coins) || 0)),
    instances: stale ? [] : insts.slice(0, 200).map((i) => ({
      contract: String(i.contract || ''), covenant_id: i.covenant_id || null, txid: String(i.txid || ''), index: Number(i.index || 0),
      value: String(instanceAmount(i) ?? '0'), state_hex: String(i.state_hex || ''), unspent: i.unspent !== false,
    })),
    tier: String(tier || 'Free'),
    site: siteFolder(p),
    // the event's data sources, { name: { fields, at, stale } }. Information only.
    data: row?.data && typeof row.data === 'object' ? row.data : {},
    reducedMotion: !!reducedMotion,
    buttonZone: CARD_BUTTON_ZONE,
  };
}

/** The folder of a project's live site files ('' while it has none that passed review). */
export function siteFolder(p) {
  const u = p?.ui;
  if (!p?.id || !u || u.review !== 'passed' || u.version === null || u.version === undefined) return '';
  if (!/^[0-9a-f]{64}$/i.test(String(p.id)) || !/^\d+$/.test(String(u.version))) return '';
  return apiUrl(`/site-bundle/${String(p.id).toLowerCase()}/${u.version}`);
}

/** Token values from card data. */
export function cardTokenValues(d) {
  return { locked: d.locked, pot: d.locked, open: String(d.counts.open ?? '-'), live: String(d.counts.live ?? '-'), done: String(d.counts.done ?? '-'), coins: String(d.coins ?? '-'), name: d.event.name, line: d.event.line, tier: d.tier, site: d.site || '', kit: CARD_KIT_FOLDER, data: d.data || {} };
}

/** Only restart a sealed card when a value baked into its HTML changes.
 * Script-only cards receive their updates through the live data channel. */
export function cardFrameKey(html, data) {
  const values = cardTokenValues(data);
  const fields = [data.event.id, data.stale];
  for (const [token] of String(html || '').matchAll(/\{\{[^{}]{1,128}\}\}/g)) {
    fields.push(fillCardTokens(token, values));
  }
  return JSON.stringify(fields);
}

const MIME = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', avif: 'image/avif', svg: 'image/svg+xml', woff2: 'font/woff2', woff: 'font/woff', ttf: 'font/ttf', otf: 'font/otf', mp3: 'audio/mpeg', ogg: 'audio/ogg', wav: 'audio/wav', m4a: 'audio/mp4' };
const b64 = (bytes) => { let t = ''; for (let i = 0; i < bytes.length; i += 0x8000) t += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000)); return btoa(t); };
const asBytes = (f) => (f instanceof Uint8Array ? f : f?.bytes ? new Uint8Array(f.bytes) : new TextEncoder().encode(f?.text ?? String(f ?? '')));
const asText = (f) => (typeof f === 'string' ? f : f?.text !== undefined ? f.text : new TextDecoder().decode(asBytes(f)));

/**
 * For Studio's preview, before the site files are on Covex: classic scripts and style sheets the
 * card loads from {{site}}/ are put inside the card, and images and fonts become data: URIs.
 * Module scripts cannot be put inside (their imports need the real files); they run once the
 * event is published. Returns { html, modules } where modules lists the paths left out.
 */
export function inlineSiteFiles(html, files = {}) {
  const modules = [];
  const get = (p) => files[String(p).replace(/^\.?\//, '')];
  let out = String(html ?? '').replace(/<script\b([^>]*?)\ssrc\s*=\s*(["'])\{\{site\}\}\/([^"']+)\2([^>]*)>\s*<\/script\s*>/gi, (all, a, _q, path, b) => {
    const attrs = `${a}${b}`;
    if (/type\s*=\s*["']?module/i.test(attrs)) { modules.push(path); return all; }
    const f = get(path);
    return f ? `<script${attrs}>${asText(f).replace(/<\/script/gi, '<\\/script')}</script>` : all;
  });
  out = out.replace(/<link\b[^>]*?href\s*=\s*(["'])\{\{site\}\}\/([^"']+\.css)\1[^>]*>/gi, (all, _q, path) => { const f = get(path); return f ? `<style>${asText(f)}</style>` : all; });
  out = out.replace(/\{\{site\}\}\/([A-Za-z0-9._\-/]+\.(png|jpe?g|webp|gif|avif|svg|woff2?|ttf|otf|mp3|ogg|wav|m4a))/gi, (all, path, ext) => {
    const f = get(path);
    return f ? `data:${MIME[ext.toLowerCase()]};base64,${b64(asBytes(f))}` : all;
  });
  return { html: out, modules };
}

// Runs first inside the frame: the read only covexCard API, fed only by the parent page.
const RUNTIME = `<script>(function(){var D=null,L=[];function emit(){for(var i=0;i<L.length;i++){try{L[i](D)}catch(e){}}}
var api={on:function(f){if(typeof f==='function'){L.push(f);if(D){try{f(D)}catch(e){}}}},get data(){return D}};
try{Object.defineProperty(window,'covexCard',{value:Object.freeze(api),writable:false,configurable:false})}catch(e){}
window.addEventListener('message',function(e){if(e.source!==window.parent||!e.data||e.data.type!=='COVEX_CARD_DATA')return;D=e.data.data;emit()});})();</script>`;
const BASE = '<style>html,body{margin:0;width:100%;height:100%;overflow:hidden;background:transparent}</style>';

function injectHead(html, extra) {
  const s = String(html ?? '');
  if (/<head\b[^>]*>/i.test(s)) return s.replace(/<head\b[^>]*>/i, (m) => `${m}${extra}`);
  if (/<html\b[^>]*>/i.test(s)) return s.replace(/<html\b[^>]*>/i, (m) => `${m}<head>${extra}</head>`);
  return `<!doctype html><html><head>${extra}</head><body>${s}</body></html>`;
}

/** The document the sealed runner installs: Covex base style and API first, tokens filled. */
export function cardDocument(html, values) {
  return injectHead(fillCardTokens(html, values), `${BASE}${RUNTIME}`);
}

/** The still frame for reduced motion: no scripts, no SMIL, CSS motion off, tokens filled. */
export function stillCardDocument(html, values) {
  const s = fillCardTokens(html, values)
    .replace(/<script\b[\s\S]*?<\/script\s*>/gi, '')
    .replace(/<script\b[^>]*>/gi, '')
    .replace(/<(animate|animateTransform|animateMotion|set)\b[^>]*\/>/gi, '')
    .replace(/<(animate|animateTransform|animateMotion|set)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '')
    .replace(/\son[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '');
  return injectHead(s, `${BASE}<style>*,*::before,*::after{animation:none!important;transition:none!important}</style>`);
}

const cache = new Map();
/** The reviewed card file of a project, read once per page. */
export function loadCardCode(url, fetchImpl = globalThis.fetch) {
  if (!url) return Promise.resolve('');
  if (!cache.has(url)) {
    const p = fetchImpl(url, { headers: { accept: 'text/plain' } }).then((r) => (r.ok ? r.text() : '')).catch(() => '');
    p.then((t) => { if (!t) cache.delete(url); });
    cache.set(url, p);
  }
  return cache.get(url);
}
