// cardStyle.js (owner t60u, t61u, t63u). The creator designs the Explore card of an event.
// "style" mode: Covex draws the card from the creator's choices. "code" mode: the creator's own
// HTML/CSS/SVG/JS card runs sealed (lib/platform/cardFrame.js). In both, Covex draws one thing on
// top, the action button into the event page. Nothing else is added: figures such as the pot or
// the tier show only when the creator picks them.
// The rules here mirror the server (platform.rs normalize_card, review_card_code), so Studio gives
// the answer before the deploy and the preview matches the stored card.

export const CARD_LABELS = ['Details', 'Join', 'Play', 'Open', 'Bet', 'Enter', 'Start', 'Watch'];
export const CARD_SHOW = ['pot', 'open', 'live', 'done', 'coins', 'tier'];
export const CARD_SHOW_TEXT = { pot: 'Locked KAS', open: 'Open count', live: 'Live count', done: 'Done count', coins: 'Coins', tier: 'Placement tier' };
export const CARD_BUTTONS = ['filled', 'outline', 'soft'];
export const CARD_BGS = ['solid', 'gradient', 'cover'];
export const CARD_FITS = ['cover', 'contain'];
export const CARD_HOVERS = ['none', 'lift', 'glow'];
export const CARD_CODE_MAX = 512 * 1024;
export const CARD_DEFAULT_ACCENT = '#49eacb';
export const CARD_DEFAULT_BG = '#0a0d11';
/** Covex keeps the bottom of every card for its button. A custom card can draw under it. */
export const CARD_BUTTON_ZONE = 72;
const BANNED = ['covex', 'official', 'verified', 'verify', 'claimreward', 'reward', 'airdrop', 'giveaway', 'admin', 'support',
  'moderator', 'seedphrase', 'recoveryphrase', 'privatekey', 'doubleyour', 'freekas', 'kaspateam'];

export function parseHex(s) {
  let t = String(s ?? '').trim().replace(/^#/, '');
  if (t.length === 3) t = t.split('').map((c) => c + c).join('');
  if (!/^[0-9a-fA-F]{6}$/.test(t)) return null;
  const v = parseInt(t, 16);
  return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
}
export const hexOf = (c) => `#${c.map((x) => x.toString(16).padStart(2, '0')).join('')}`;
const lin = (c) => { const s = c / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; };
export const luminance = (c) => 0.2126 * lin(c[0]) + 0.7152 * lin(c[1]) + 0.0722 * lin(c[2]);
export function contrast(a, b) { const x = luminance(a); const y = luminance(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); }
// Rust f64::round rounds half away from zero; Math.round rounds half up. Same for non-negatives.
export const mix = (a, b, t) => a.map((x, i) => Math.min(255, Math.max(0, Math.round(x * (1 - t) + b[i] * t))));

/** The colour nearest to fg that reads at min against every background (5% steps). */
export function readableOn(fg, bgs, min = 4.5) {
  const ok = (c) => bgs.every((b) => contrast(c, b) >= min);
  if (ok(fg)) return fg;
  const avg = bgs.reduce((n, b) => n + luminance(b), 0) / Math.max(1, bgs.length);
  const target = avg < 0.18 ? [255, 255, 255] : [0, 0, 0];
  for (let i = 1; i <= 20; i += 1) { const c = mix(fg, target, i * 0.05); if (ok(c)) return c; }
  return target;
}
/** White or near black, whichever reads better on a filled button (always at least 4.58:1). */
export function inkOn(bg) { const w = [255, 255, 255]; const k = [5, 5, 10]; return contrast(w, bg) >= contrast(k, bg) ? w : k; }

const LEET = { 0: 'o', 1: 'i', 3: 'e', 5: 's', 7: 't' };
const squash = (s) => Array.from(String(s).toLowerCase()).filter((c) => /[\p{L}\p{N}]/u.test(c)).map((c) => LEET[c] || c).join('');
/** '' when a short creator text is fine, else the reason. */
export function cardTextProblem(s, max, what) {
  const t = String(s ?? '');
  if (Array.from(t).length > max) return `The ${what} is at most ${max} characters.`;
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f-\u009f<>{}\u2013\u2014]/.test(t)) return `The ${what} has a character that is not allowed.`;
  const q = squash(t);
  const w = BANNED.find((b) => q.includes(b));
  return w ? `The ${what} cannot say "${w}": it must not look like a Covex notice.` : '';
}
const words = (s) => String(s ?? '').split(/\s+/).filter(Boolean).join(' ');

/** The card as the server stores it, or throws the server's reason. null stays null. */
export function normalizeCard(raw) {
  if (raw == null) return null;
  if (typeof raw !== 'object' || Array.isArray(raw)) throw new Error('The card style is a set of choices.');
  const pick = (v, allowed, d) => { const s = String(v ?? '').trim(); if (!s) return d; if (allowed.includes(s)) return s; throw new Error(`"${s.slice(0, 20)}" is not one of ${allowed.join(', ')}.`); };
  const color = (v, d, what) => { const s = String(v ?? '').trim(); if (!s) return parseHex(d); const c = parseHex(s); if (!c) throw new Error(`The ${what} is a hex colour like #49eacb.`); return c; };
  const text = (v, max, what) => { const s = words(v); const p = cardTextProblem(s, max, what); if (p) throw new Error(p); return s; };
  const pct = (v, d) => { const n = Number(v); return Number.isFinite(n) && v !== '' && v !== null ? Math.min(100, Math.max(0, Math.round(n))) : d; };
  const mode = pick(raw.mode, ['style', 'code'], 'style');
  const accent = color(raw.accent, CARD_DEFAULT_ACCENT, 'accent colour');
  const label = text(raw.label, 14, 'button label');
  const button = pick(raw.button, CARD_BUTTONS, 'filled');
  const bg = pick(raw.bg, CARD_BGS, 'solid');
  const bgA = color(raw.bg_a, CARD_DEFAULT_BG, 'background colour');
  const bgB = color(raw.bg_b, CARD_DEFAULT_BG, 'second background colour');
  const angle = (Number.isInteger(raw.angle) && raw.angle >= 0 ? raw.angle : 180) % 360;
  const fit = pick(raw.fit, CARD_FITS, 'cover');
  const titleIn = color(raw.title, '#f5f7fa', 'title colour');
  const badge = text(raw.badge, 12, 'corner badge');
  const hover = pick(raw.hover, CARD_HOVERS, 'lift');
  const show = [];
  for (const s of Array.isArray(raw.show) ? raw.show : []) {
    if (!CARD_SHOW.includes(s)) throw new Error(`A card can show ${CARD_SHOW.join(', ')}.`);
    if (!show.includes(s)) show.push(s);
  }
  show.sort((a, b) => CARD_SHOW.indexOf(a) - CARD_SHOW.indexOf(b));
  const body = bodyColors(bg, bgA, bgB);
  let buttonFg;
  if (button === 'filled') buttonFg = inkOn(accent);
  else buttonFg = readableOn(accent, button === 'soft' ? [...body, ...body.map((b) => mix(b, accent, 0.18))] : body, 4.5);
  const out = {
    mode, accent: hexOf(accent), label, button, button_fg: hexOf(buttonFg), bg, bg_a: hexOf(bgA), bg_b: hexOf(bgB), angle,
    fit, focus_x: pct(raw.focus_x, 50), focus_y: pct(raw.focus_y, 50), title: hexOf(readableOn(titleIn, body, 4.5)), badge, hover, show,
  };
  // Owner t255u: a cover video, one .mp4 or .webm file of the event's own site.
  const video = String(raw.video ?? '').trim();
  if (video) {
    if (video.length > 160 || !/^[A-Za-z0-9._/-]+\.(mp4|webm)$/i.test(video) || video.startsWith('/') || video.includes('..') || video.includes('//')) throw new Error('The cover video is an .mp4 or .webm file in the event files, named by its path.');
    out.video = video;
  }
  if (mode === 'code') {
    const sha = String(raw.code?.sha256 || '').toLowerCase();
    const size = Number(raw.code?.size || 0);
    if (!/^[0-9a-f]{64}$/.test(sha) || !(size > 0) || size > CARD_CODE_MAX) throw new Error(`A custom card is one HTML file of at most ${CARD_CODE_MAX / 1024} KB, named by its sha256 and size.`);
    out.code = { sha256: sha, size };
  }
  return out;
}

function bodyColors(bg, a, b) {
  if (bg === 'gradient') return [a, b];
  if (bg === 'cover') return [parseHex(CARD_DEFAULT_BG), [24, 28, 36]];
  return [a];
}

/** '' or the first problem with a draft card, in the server's words. */
export function cardProblem(raw) { try { normalizeCard(raw); return ''; } catch (e) { return String(e.message || e); } }

/** The card a stored record shows: normalized, or null for the Covex default. Never throws. */
export function storedCard(record) {
  const c = record?.card;
  if (!c || typeof c !== 'object') return null;
  try {
    const n = normalizeCard({ ...c, code: c.code });
    // Trust the stored derived colours only when they still read (defence in depth).
    const accent = parseHex(n.accent);
    const fg = parseHex(c.button_fg);
    if (fg && n.button === 'filled' && contrast(fg, accent) >= 4.5) n.button_fg = hexOf(fg);
    return n;
  } catch { return null; }
}

/** The draft a Studio form starts from: the stored card or the defaults. */
export function draftCard(record) {
  const c = storedCard(record);
  return c ? { ...c } : { mode: 'style', accent: CARD_DEFAULT_ACCENT, label: '', button: 'filled', bg: 'solid', bg_a: CARD_DEFAULT_BG, bg_b: '#1b2330', angle: 160, fit: 'contain', focus_x: 50, focus_y: 50, title: '#f5f7fa', badge: '', hover: 'lift', show: [] };
}

/** The button label: the creator's, else the event's own action word, else Details. */
export function cardLabel(card, fallback = '') {
  const own = words(card?.label);
  if (own && !cardTextProblem(own, 14, 'button label')) return own;
  const f = words(fallback);
  return f && !cardTextProblem(f, 14, 'button label') ? f : 'Open';
}

/** Inline CSS custom properties for a styled card. */
export function cardVars(card, coverSrc = '') {
  if (!card) return {};
  const v = { '--cs-accent': card.accent, '--cxc-accent': card.accent, '--cxc-btn-fg': card.button_fg, '--cxc-title': card.title, '--cxc-fit': card.fit, '--cxc-pos': `${card.focus_x}% ${card.focus_y}%`, '--cxc-badge-fg': hexOf(inkOn(parseHex(card.accent) || [73, 234, 203])) };
  // The creator's line keeps a readable muted grey on any background.
  v['--cxc-muted'] = hexOf(readableOn([154, 164, 178], bodyColors(card.bg, parseHex(card.bg_a) || [10, 13, 17], parseHex(card.bg_b) || [10, 13, 17]), 4.5));
  if (card.bg === 'gradient') v['--cxc-bg'] = `linear-gradient(${card.angle}deg, ${card.bg_a}, ${card.bg_b})`;
  else if (card.bg === 'cover' && coverSrc) v['--cxc-bg'] = `linear-gradient(rgba(10,13,17,0.84), rgba(10,13,17,0.92)), url("${String(coverSrc).replace(/["\\\n]/g, '')}") center / cover no-repeat`;
  else if (card.bg === 'cover') v['--cxc-bg'] = CARD_DEFAULT_BG;
  else v['--cxc-bg'] = card.bg_a;
  return v;
}

/** The figure chips a creator picked, from an Explore row. */
export function cardFigures(card, facts) {
  if (!card?.show?.length) return [];
  const out = [];
  for (const k of card.show) {
    if (k === 'pot') out.push({ key: k, text: facts.pot });
    else if (k === 'tier') out.push({ key: k, text: facts.tier });
    else if (k === 'coins') out.push({ key: k, text: `${facts.coins} ${facts.coins === '1' ? 'coin' : 'coins'}` });
    else out.push({ key: k, text: `${facts[k]} ${k}` });
  }
  return out;
}

// ── custom card code ─────────────────────────────────────────────────────────
// Same rules as platform.rs review_card_code (runtime stream G5). The sealed frame has no network
// and cannot move the page, so plain words inside scripts ("://", "fetch(") are fine. What loads
// something must be the event's own site files ({{site}}/path) or a data: URI.
const CODE_BAD = [
  ['javascript:', 'javascript: links'], ['vbscript:', 'vbscript: links'],
  ['<iframe', 'frames'], ['<frame', 'frames'], ['<object', 'embedded objects'], ['<embed', 'embedded objects'],
  ['<portal', 'portals'], ['<fencedframe', 'frames'], ['<base', 'a base element'], ['<form', 'forms'],
  ['http-equiv', 'meta http-equiv'], ['top.location', 'moving the page'], ['parent.location', 'moving the page'],
];
/** The graphics kit: the one Covex file a card may load besides its own site files. */
export const CARD_KIT_REF = '{{kit}}/gfx.js';
/** True for a reference a card may load: its own site files, a fragment, or a data: image, font or sound. */
export function cardRefOk(v) {
  const t = String(v ?? '').trim();
  const l = t.toLowerCase();
  if (!t || t.startsWith('#')) return true;
  if (t === CARD_KIT_REF) return true;
  if (t.startsWith('{{site}}/')) { const r = t.slice(9); return !r.includes('..') && !r.includes('//') && !r.includes(':'); }
  return l.startsWith('data:image/') || l.startsWith('data:font/') || l.startsWith('data:application/font') || l.startsWith('data:audio/');
}
/** '' when a custom card file passes the automated review, else the reason (server rules). */
export function cardCodeProblem(text, size = new TextEncoder().encode(String(text ?? '')).length) {
  const s = String(text ?? '');
  if (!s || !size || size > CARD_CODE_MAX) return `A custom card is 1 byte to ${CARD_CODE_MAX / 1024} KB.`;
  if (s.includes('\u0000')) return 'The card holds a NUL byte.';
  const lc = s.replace(/[A-Z]/g, (c) => c.toLowerCase());
  for (const [bad, why] of CODE_BAD) if (lc.includes(bad)) return `A card may not use ${why}.`;
  const noScripts = s.replace(/<script\b([^>]*)>[\s\S]*?<\/script\s*>/gi, '<script$1></script>')
    .split('http://www.w3.org/2000/svg').join('').split('http://www.w3.org/1999/xlink').join('').split('http://www.w3.org/1999/xhtml').join('');
  const attr = /\s(?:src|href|xlink:href|poster|data|action|formaction|srcset)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi;
  for (const m of noScripts.matchAll(attr)) if (!cardRefOk(m[1] ?? m[2] ?? m[3] ?? '')) return "A card loads only the event's own files ({{site}}/path) or data: URIs. Put libraries, images and fonts in the event files.";
  for (const m of noScripts.matchAll(/url\(\s*["']?\s*([^"')\s]*)/gi)) if (!cardRefOk(m[1])) return 'CSS in a card loads only {{site}}/ files or data: URIs.';
  for (const m of noScripts.matchAll(/@import\s+(?:url\()?\s*["']?\s*([^"')\s;]*)/gi)) if (!String(m[1]).startsWith('{{site}}/')) return 'A card imports CSS only from {{site}}/ files.';
  for (const m of lc.matchAll(/<script\b[^>]*>/g)) {
    const src = /\ssrc\s*=\s*["']?\s*([^"'\s>]*)/.exec(m[0]);
    if (src && !src[1].startsWith('{{site}}/') && src[1] !== CARD_KIT_REF) return 'A card script with src loads one of the event\'s own files, <script src="{{site}}/lib/three.module.js">, or the Covex graphics kit, <script src="{{kit}}/gfx.js">.';
  }
  return '';
}

/** An empty card page: the bare page and the data hook, no design (owner t306u: nothing pre-made). */
export const CARD_CODE_STARTER = `<!doctype html>
<html>
<head>
<style>
  body { margin: 0; height: 100vh; overflow: hidden; }
</style>
</head>
<body>
  <script>
    // covexCard.on gives this event's own data: name, line, locked, counts. No network here.
    covexCard.on(function (d) {
    });
  </script>
</body>
</html>
`;
