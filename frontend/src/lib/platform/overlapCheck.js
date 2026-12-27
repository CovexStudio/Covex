// overlapCheck.js: the overlap warning in Studio publish "Run the checks".
// The creator's site pages and card are drawn in script free srcdoc iframes at seven phone to desktop
// widths. The PARENT page measures them (the frames are sandboxed with allow-same-origin and no
// allow-scripts, so nothing inside runs and the parent can read their layout). Elements that overlap each
// other, overflow sideways, or have cut-off text become plain English lines with the page and the width.
// This is a warning only. It never blocks Deploy.
import { inertCreatorPreviewHtml } from '../creatorSitePreview.js';
import { cardTokenValues, stillCardDocument } from './cardFrame.js';
import { kasText } from '../covenantGames.js';

export const CHECK_WIDTHS = Object.freeze([320, 375, 390, 430, 440, 768, 1280]);
const MAX_PAGES = 12;
const MAX_PER_KIND = 3; // lines per kind per page and width, so a messy page stays readable
const MAX_HEIGHT = 12000;

const MIME = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml', avif: 'image/avif', woff2: 'font/woff2', woff: 'font/woff', ttf: 'font/ttf', otf: 'font/otf', css: 'text/css' };
const extOf = (p) => String(p).split('?')[0].split('#')[0].split('.').pop().toLowerCase();

function toBase64(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

/** Resolve a bundle relative reference ("css/a.css", "../img/x.png", "/img/x.png") against the page path. */
export function resolveBundlePath(ref, fromPath, files) {
  const r = String(ref || '').trim().split('#')[0].split('?')[0];
  if (!r || /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(r)) return '';
  const parts = r.startsWith('/') ? [] : String(fromPath || '').split('/').slice(0, -1);
  for (const seg of r.split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') parts.pop(); else parts.push(seg);
  }
  const p = parts.join('/');
  return files && Object.prototype.hasOwnProperty.call(files, p) ? p : '';
}

const dataUrl = (path, bytes) => `data:${MIME[extOf(path)] || 'application/octet-stream'};base64,${toBase64(bytes)}`;

function inlineCssUrls(css, cssPath, files) {
  return String(css).replace(/url\(\s*(['"]?)([^'")]+)\1\s*\)/gi, (m, _q, ref) => {
    const p = resolveBundlePath(ref, cssPath, files);
    return p ? `url("${dataUrl(p, files[p])}")` : m;
  });
}

/**
 * One page of the creator's bundle as a self contained, script free document: style sheets and images
 * come from the bundle (inlined), scripts, inline handlers and meta refresh are removed.
 * Returns { html, hadScripts }.
 */
export function siteDocument(files, path) {
  const text = new TextDecoder().decode(files[path]);
  const hadScripts = /<script\b/i.test(text);
  const inert = inertCreatorPreviewHtml(text);
  if (typeof DOMParser !== 'function') return { html: inert, hadScripts };
  const doc = new DOMParser().parseFromString(inert, 'text/html');
  doc.querySelectorAll('link[rel~="stylesheet"][href]').forEach((link) => {
    const p = resolveBundlePath(link.getAttribute('href'), path, files);
    if (!p) { link.remove(); return; }
    const style = doc.createElement('style');
    style.textContent = inlineCssUrls(new TextDecoder().decode(files[p]), p, files).replace(/<\/style/gi, '<\\/style');
    link.replaceWith(style);
  });
  doc.querySelectorAll('style').forEach((st) => { if (/url\(/i.test(st.textContent)) st.textContent = inlineCssUrls(st.textContent, path, files); });
  doc.querySelectorAll('img[src], source[src], image[href]').forEach((el) => {
    const attr = el.hasAttribute('src') ? 'src' : 'href';
    const p = resolveBundlePath(el.getAttribute(attr), path, files);
    if (p && /^(png|jpe?g|gif|webp|svg|avif)$/.test(extOf(p))) el.setAttribute(attr, dataUrl(p, files[p]));
  });
  doc.querySelectorAll('video[poster]').forEach((v) => v.removeAttribute('poster'));
  doc.querySelectorAll('[style*="url("]').forEach((el) => el.setAttribute('style', inlineCssUrls(el.getAttribute('style'), path, files)));
  return { html: `<!doctype html>${doc.documentElement.outerHTML}`, hadScripts };
}

// ---- pure geometry, tested without a browser -------------------------------------------------

/** Overlap of two boxes {left, top, right, bottom}: { w, h, area } or null. */
export function intersection(a, b) {
  const w = Math.min(a.right, b.right) - Math.max(a.left, b.left);
  const h = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
  return w > 0 && h > 0 ? { w, h, area: w * h } : null;
}
const areaOf = (r) => Math.max(0, r.right - r.left) * Math.max(0, r.bottom - r.top);

/**
 * Pairs of text or control boxes that sit on top of each other. A small touch (under 3 px either way)
 * or under 15 percent of the smaller box is ignored, so tight but fair layouts are not flagged.
 * Items: { id, label, rect, related(otherId) -> bool }
 */
export function overlapPairs(items) {
  const out = [];
  for (let i = 0; i < items.length; i += 1) {
    for (let j = i + 1; j < items.length; j += 1) {
      const a = items[i]; const b = items[j];
      if (a.related?.(b.id) || b.related?.(a.id)) continue;
      const x = intersection(a.rect, b.rect);
      if (!x || x.w < 3 || x.h < 3) continue;
      if (x.area < 0.15 * Math.min(areaOf(a.rect), areaOf(b.rect))) continue;
      out.push([a, b]);
    }
  }
  return out;
}

const q = (s) => `"${String(s).replace(/\s+/g, ' ').trim().slice(0, 40)}"`;
export const pageName = (p) => (p === 'card' ? 'the card' : `the page ${p}`);
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);

/** The plain English line for one problem. */
export function sentence(p) {
  const where = `On ${pageName(p.page)} at ${p.width} px wide`;
  if (p.kind === 'overlap') return `${where}, ${p.a} and ${p.b} overlap.`;
  if (p.kind === 'covered') return `${where}, ${p.a} is covered by ${p.b}.`;
  if (p.kind === 'wide' && p.page === 'card') return `${where}, the card content is ${p.by} px wider than the card.`;
  if (p.kind === 'wide') return `${where}, the page is ${p.by} px wider than the screen, so it scrolls sideways.`;
  if (p.kind === 'overflow') return `${where}, ${p.a} runs ${p.by} px past the edge of the screen.`;
  if (p.kind === 'cut') return `${where}, ${p.a} is cut off.`;
  return `${where}, ${p.a || 'something'} may not fit.`;
}

/** Same problem at several widths becomes one line listing the widths. */
export function groupProblems(list) {
  const map = new Map();
  for (const p of list) {
    const key = `${p.page}|${p.kind}|${p.a || ''}|${p.b || ''}`;
    if (!map.has(key)) map.set(key, { ...p, widths: [] });
    const g = map.get(key);
    if (!g.widths.includes(p.width)) g.widths.push(p.width);
    if (p.by && p.by > (g.by || 0)) g.by = p.by;
  }
  return [...map.values()].map((g) => {
    g.widths.sort((x, y) => x - y);
    const w = g.widths.length === 1 ? `${g.widths[0]} px wide` : `${g.widths.join(', ')} px wide`;
    return { ...g, text: sentence({ ...g, width: g.widths[0] }).replace(/ at \d+ px wide/, ` at ${w}`) };
  });
}

// ---- measuring a live frame ----------------------------------------------------------------

const REPLACED = new Set(['IMG', 'VIDEO', 'CANVAS', 'SVG', 'INPUT', 'BUTTON', 'SELECT', 'TEXTAREA', 'IFRAME']);
const CONTROL = new Set(['BUTTON', 'INPUT', 'SELECT', 'TEXTAREA', 'A']);
const SKIP = new Set(['SCRIPT', 'STYLE', 'HEAD', 'META', 'LINK', 'TITLE', 'NOSCRIPT', 'BR', 'TEMPLATE']);

function nameOf(el) {
  const t = (el.getAttribute('aria-label') || el.getAttribute('alt') || el.textContent || el.getAttribute('placeholder') || '').replace(/\s+/g, ' ').trim();
  const tag = el.tagName.toLowerCase();
  const kind = tag === 'img' || tag === 'svg' ? 'the image' : tag === 'button' || el.getAttribute('role') === 'button' ? 'the button' : tag === 'a' ? 'the link' : /^h[1-6]$/.test(tag) ? 'the heading' : tag === 'input' || tag === 'textarea' || tag === 'select' ? 'the field' : 'the text';
  return t ? `${kind} ${q(t)}` : `${kind} (${tag}${el.className && typeof el.className === 'string' ? `.${el.className.split(/\s+/)[0]}` : ''})`;
}

function textRect(el, win) {
  const doc = el.ownerDocument;
  let l = Infinity; let t = Infinity; let r = -Infinity; let b = -Infinity; let any = false;
  for (const n of el.childNodes) {
    if (n.nodeType !== 3 || !n.nodeValue.trim()) continue;
    const range = doc.createRange();
    range.selectNodeContents(n);
    for (const rc of range.getClientRects()) {
      if (rc.width < 1 || rc.height < 1) continue;
      any = true; l = Math.min(l, rc.left); t = Math.min(t, rc.top); r = Math.max(r, rc.right); b = Math.max(b, rc.bottom);
    }
  }
  return any ? { left: l + win.scrollX, top: t + win.scrollY, right: r + win.scrollX, bottom: b + win.scrollY } : null;
}

function visible(el, win) {
  const cs = win.getComputedStyle(el);
  if (cs.display === 'none' || cs.visibility === 'hidden' || cs.visibility === 'collapse' || Number(cs.opacity) === 0) return null;
  return cs;
}

/** Collect the text and control boxes of a laid out document, with the clip box of each. */
export function collectBoxes(win) {
  const doc = win.document;
  const items = [];
  const ids = new Map();
  let n = 0;
  const idOf = (el) => { if (!ids.has(el)) { n += 1; ids.set(el, n); } return ids.get(el); };
  const walk = (el, clipRects) => {
    if (SKIP.has(el.tagName.toUpperCase())) return;
    const cs = visible(el, win);
    if (!cs) return;
    const tag = el.tagName.toUpperCase();
    let clips = clipRects;
    if (/(hidden|clip)/.test(cs.overflowX + cs.overflowY) && el !== doc.body && el !== doc.documentElement) {
      const rc = el.getBoundingClientRect();
      clips = [...clips, { left: rc.left + win.scrollX, top: rc.top + win.scrollY, right: rc.right + win.scrollX, bottom: rc.bottom + win.scrollY, el, x: /(hidden|clip)/.test(cs.overflowX), y: /(hidden|clip)/.test(cs.overflowY) }];
    }
    const replaced = REPLACED.has(tag) || tag === 'svg';
    const rc = el.getBoundingClientRect();
    const own = replaced ? { left: rc.left + win.scrollX, top: rc.top + win.scrollY, right: rc.right + win.scrollX, bottom: rc.bottom + win.scrollY } : textRect(el, win);
    if (own && (own.right - own.left) >= 2 && (own.bottom - own.top) >= 2) {
      items.push({ el, id: idOf(el), label: nameOf(el), rect: own, cs, clips, replaced, control: CONTROL.has(tag) || el.getAttribute('role') === 'button', text: !replaced });
    }
    if (tag === 'SVG' || tag === 'VIDEO' || tag === 'CANVAS' || tag === 'IFRAME' || tag === 'BUTTON' || tag === 'SELECT') return; // a unit: its inside is not measured on its own
    for (const c of el.children) walk(c, clips);
  };
  if (doc.body) walk(doc.body, []);
  return items;
}

/** Problems of one laid out frame. width is the frame width in px. */
export function measureFrame(win, { page, width, height = 0 }) {
  const problems = [];
  const add = (p, count) => { if ((count[p.kind] = (count[p.kind] || 0) + 1) <= MAX_PER_KIND) problems.push({ page, width, ...p }); };
  const count = {};
  const doc = win.document;
  const scrollW = Math.max(doc.documentElement.scrollWidth, doc.body ? doc.body.scrollWidth : 0);
  if (scrollW > width + 1) add({ kind: 'wide', by: Math.round(scrollW - width) }, count);
  const items = collectBoxes(win);
  // Sideways overflow of single elements (not for the whole page again, and not when a clip hides it on purpose).
  for (const it of items) {
    const clippedSideways = it.clips.some((c) => c.x);
    if (clippedSideways || height) continue; // a card clips on purpose; its cut text is reported below
    const over = Math.max(it.rect.right - width, -it.rect.left);
    if (over > 1) add({ kind: 'overflow', a: it.label, by: Math.round(over) }, count);
  }
  // Cut-off text. A card is a fixed box that hides what does not fit, so text below its edge is cut off.
  for (const it of items) {
    if (height && it.text && (it.rect.bottom > height + 2 || it.rect.right > width + 2)) { add({ kind: 'cut', a: it.label }, count); continue; }
    if (!it.text) continue;
    const el = it.el;
    const cs = it.cs;
    const clipX = /(hidden|clip)/.test(cs.overflowX); const clipY = /(hidden|clip)/.test(cs.overflowY);
    const ownCut = (clipX && el.scrollWidth > el.clientWidth + 1) || (clipY && el.scrollHeight > el.clientHeight + 1) || (cs.webkitLineClamp && cs.webkitLineClamp !== 'none' && el.scrollHeight > el.clientHeight + 1);
    const ancestorCut = it.clips.some((c) => c.el !== el && ((c.x && (it.rect.left < c.left - 2 || it.rect.right > c.right + 2)) || (c.y && (it.rect.top < c.top - 2 || it.rect.bottom > c.bottom + 2))));
    if (ownCut || ancestorCut) add({ kind: 'cut', a: it.label }, count);
  }
  // Overlap of text and controls.
  const contains = (a, b) => a.el.contains(b.el) || b.el.contains(a.el);
  const byId = new Map(items.map((i) => [i.id, i]));
  const pool = items.filter((i) => i.text || i.control);
  for (const [a, b] of overlapPairs(pool.map((i) => ({ ...i, related: (oid) => contains(i, byId.get(oid)) })))) {
    add({ kind: 'overlap', a: a.label, b: b.label }, count);
  }
  // Text hidden under an image, video or other unrelated block at its centre.
  for (const it of items) {
    if (!it.text || !win.document.elementFromPoint) continue;
    const cx = (it.rect.left + it.rect.right) / 2 - win.scrollX; const cy = (it.rect.top + it.rect.bottom) / 2 - win.scrollY;
    if (cx < 0 || cy < 0 || cx > win.innerWidth || cy > win.innerHeight) continue;
    const top = win.document.elementFromPoint(cx, cy);
    if (!top || top === it.el || it.el.contains(top) || top.contains(it.el)) continue;
    const ti = byId.get(ids(items, top));
    if (ti && (ti.text || ti.control)) continue; // already an overlap line
    if (REPLACED.has(top.tagName.toUpperCase()) || top.tagName.toLowerCase() === 'svg') add({ kind: 'covered', a: it.label, b: nameOf(top) }, count);
  }
  return problems;
}
function ids(items, el) { const f = items.find((i) => i.el === el); return f ? f.id : -1; }

// ---- running it in the page ------------------------------------------------------------------

function frameFor(parent, html, width, height) {
  const f = parent.createElement('iframe');
  f.setAttribute('sandbox', 'allow-same-origin'); // scripts stay off: nothing in the creator's file runs
  f.setAttribute('aria-hidden', 'true');
  f.tabIndex = -1;
  f.referrerPolicy = 'no-referrer';
  f.style.cssText = `position:fixed;left:-20000px;top:0;width:${width}px;height:${height}px;border:0;opacity:0;pointer-events:none`;
  f.srcdoc = html;
  return f;
}

const loaded = (f) => new Promise((res) => {
  let done = false;
  const fin = () => { if (!done) { done = true; res(); } };
  f.addEventListener('load', fin, { once: true });
  setTimeout(fin, 6000);
  parentAppend(f);
});
let host = null;
function parentAppend(f) { host.appendChild(f); }

async function settle(win) {
  try { await Promise.race([win.document.fonts?.ready, new Promise((r) => setTimeout(r, 1500))]); } catch { /* ignore */ }
  const imgs = [...win.document.images].filter((i) => !i.complete);
  if (imgs.length) await Promise.race([Promise.all(imgs.map((i) => new Promise((r) => { i.addEventListener('load', r, { once: true }); i.addEventListener('error', r, { once: true }); }))), new Promise((r) => setTimeout(r, 2500))]);
}

/**
 * Check the creator's site pages and card. files: { path: Uint8Array } (may be null), cardHtml: the card
 * code text or ''. Resolves { problems, lines, pages, notes } and never throws.
 */
export async function runOverlapCheck({ files, entry = 'index.html', cardHtml = '', widths = CHECK_WIDTHS, parentDocument = globalThis.document } = {}) {
  const problems = [];
  const notes = [];
  const pagesChecked = [];
  if (!parentDocument || typeof parentDocument.createElement !== 'function') return { problems, lines: [], pages: pagesChecked, notes: ['The overlap check needs a browser.'] };
  host = parentDocument.createElement('div');
  host.setAttribute('aria-hidden', 'true');
  host.style.cssText = 'position:fixed;left:-20000px;top:0;width:0;height:0;overflow:hidden';
  parentDocument.body.appendChild(host);
  const jobs = [];
  if (files) {
    const htmlPaths = Object.keys(files).filter((p) => /\.html?$/i.test(p)).sort((a, b) => (a === entry ? -1 : b === entry ? 1 : a.localeCompare(b)));
    if (htmlPaths.length > MAX_PAGES) notes.push(`Only the first ${MAX_PAGES} of ${htmlPaths.length} pages were checked.`);
    for (const p of htmlPaths.slice(0, MAX_PAGES)) {
      try {
        const d = siteDocument(files, p);
        if (d.hadScripts) notes.push(`${cap(pageName(p))} builds parts of itself with scripts. The check cannot run scripts, so it only measured what is in the page file and its style sheets.`);
        jobs.push({ page: p, html: d.html, card: false });
      } catch { notes.push(`${cap(pageName(p))} could not be read for the check.`); }
    }
  }
  if (cardHtml) {
    const sample = cardTokenValues({
      locked: kasText(1_250_000_000n), counts: { open: 3, live: 2, done: 1 }, coins: 4,
      event: { name: 'Event name', line: 'A short line about the event' }, tier: 'Free',
    });
    jobs.push({ page: 'card', html: stillCardDocument(cardHtml, sample), card: true });
  }
  try {
    for (const job of jobs) {
      pagesChecked.push(job.page);
      for (const w of widths) {
        const fw = job.card ? Math.min(w - 32, 420) : w;
        const fh = job.card ? Math.round(fw * 10 / 16) : 800;
        const f = frameFor(parentDocument, job.html, fw, fh);
        try {
          await loaded(f);
          const win = f.contentWindow;
          if (!win || !win.document || !win.document.body) { notes.push(`${cap(pageName(job.page))} did not load at ${w} px wide.`); continue; }
          await settle(win);
          if (!job.card) f.style.height = `${Math.min(MAX_HEIGHT, Math.max(800, win.document.documentElement.scrollHeight))}px`;
          const found = measureFrame(win, { page: job.page, width: fw, height: job.card ? fh : 0 });
          for (const p of found) problems.push({ ...p, width: w });
        } catch { notes.push(`${cap(pageName(job.page))} could not be measured at ${w} px wide.`); } finally { f.remove(); }
      }
    }
  } finally { host.remove(); host = null; }
  const grouped = groupProblems(problems);
  return { problems, lines: grouped.map((g) => g.text), pages: pagesChecked, notes };
}
