// coverTextCheck.js (owner t281u, grokbot3): Studio "Run the checks" for the text inside a moving SVG
// card image. The overlap check measures an SVG as one picture, so words drawn inside it were never
// looked at, and a title the card cut off on a phone ("Kasparo") passed. Here the card image is drawn
// the way Explore draws it (inline in a shadow root, whole or filling the 16 by 10 frame) at the cover
// size the card really has at each of the seven screen widths, and every <text> in it is measured
// against that frame and the safe area Studio marks on the preview. An SVG can load no fonts (no data:
// or outside links), so each phone draws its words in its own fonts: every text is also measured in the
// common phone and desktop fonts of its kind, and a text that would run past the frame in one of them,
// or that textLength squeezes or stretches hard, is named too. This is a warning only, like the overlap
// check, and it never blocks Deploy. Nothing in the SVG runs: it is the same reviewed, script free SVG.
import { renderCoverSvg, sampleCoverValues, svgViewBox } from './movingCover.js';

export const COVER_CHECK_WIDTHS = Object.freeze([320, 375, 390, 430, 440, 768, 1280]);
// The cover width of an Explore card at each screen width, measured on the live list (16 by 10 frame).
export const CARD_COVER_WIDTHS = Object.freeze({ 320: 250, 375: 305, 390: 320, 430: 360, 440: 370, 768: 306, 1280: 246 });
export const cardCoverWidth = (w) => CARD_COVER_WIDTHS[w] || Math.max(200, Math.min(370, Math.round(w - 70)));
// The dashed safe area on the Studio preview (studioPublish.css .sp-cover-safe: inset 14% 5% 6%).
export const COVER_SAFE = Object.freeze({ top: 0.14, right: 0.05, bottom: 0.06, left: 0.05 });
// Long but fair live values, so a text with {{pot}} is measured with a big number in it.
export const COVER_CHECK_VALUES = Object.freeze({ pot: '9,999.99 KAS', open: '88', live: '88', done: '888', coins: '88' });
// textLength that squeezes or stretches a text by more than this (in any common font) is named.
export const FIT_LIMIT = 0.1;

const FAMILIES = {
  serif: ['serif', 'Georgia', 'Times New Roman', 'Noto Serif', 'DejaVu Serif'],
  sans: ['sans-serif', 'system-ui', 'Helvetica', 'Arial', 'Roboto', 'Noto Sans', 'DejaVu Sans'],
  mono: ['monospace', 'Menlo', 'Consolas', 'Roboto Mono', 'DejaVu Sans Mono'],
};

/** Which common fonts a phone may use for this font-family value: serif, sans or mono. */
export function familyGroup(fontFamily) {
  const f = String(fontFamily || '').toLowerCase();
  if (/mono|courier|consolas|menlo|monaco/.test(f)) return 'mono';
  if (/sans-serif|\bsans\b|arial|helvetica|roboto|inter\b|system-ui|-apple-system|segoe|verdana|tahoma/.test(f)) return 'sans';
  if (/serif|georgia|times|garamond|baskerville|palatino|cambria|didot|bodoni/.test(f)) return 'serif';
  return 'sans';
}
export const fallbackFamilies = (fontFamily) => FAMILIES[familyGroup(fontFamily)];

/**
 * The problems of one width, from measured boxes. Pure, tested without a browser.
 * frame: { w, h } in px. texts: [{ label, rect: {left, top, right, bottom} in frame px,
 * grow: { left, right } px the text could widen on a phone with a wider font, fit: { length, widest, narrowest } | null }]
 */
export function coverTextProblems({ width, frame, texts, safe = COVER_SAFE }) {
  const out = [];
  const s = { left: frame.w * safe.left, right: frame.w * (1 - safe.right), top: frame.h * safe.top, bottom: frame.h * (1 - safe.bottom) };
  for (const t of texts) {
    const r = t.rect;
    if (!(r.right - r.left > 0.5 && r.bottom - r.top > 0.5)) continue;
    const g = t.grow || { left: 0, right: 0 };
    const wide = { left: r.left - g.left, right: r.right + g.right, top: r.top, bottom: r.bottom };
    if (r.left < -1 || r.top < -1 || r.right > frame.w + 1 || r.bottom > frame.h + 1) out.push({ kind: 'cover-cut', page: 'card image', width, a: t.label });
    else if (wide.left < -1 || wide.right > frame.w + 1) out.push({ kind: 'cover-font', page: 'card image', width, a: t.label });
    else if (wide.left < s.left - 1 || wide.top < s.top - 1 || wide.right > s.right + 1 || wide.bottom > s.bottom + 1) out.push({ kind: 'cover-edge', page: 'card image', width, a: t.label });
    if (t.fit && t.fit.length > 0) {
      const over = t.fit.widest / t.fit.length - 1;
      const under = 1 - t.fit.narrowest / t.fit.length;
      if (over > FIT_LIMIT) out.push({ kind: 'cover-squeeze', page: 'card image', width, a: t.label, by: Math.round(over * 100) });
      else if (under > FIT_LIMIT) out.push({ kind: 'cover-stretch', page: 'card image', width, a: t.label, by: Math.round(under * 100) });
    }
  }
  return out;
}

/** The plain English line for one card image problem. w is "320 px wide" or a list of widths. */
export function coverSentence(p, w = `${p.width} px wide`) {
  const where = `In the card image at ${w}`;
  if (p.kind === 'cover-cut') return `${where}, ${p.a} is cut off by the edge of the card.`;
  if (p.kind === 'cover-font') return `${where}, ${p.a} fits in this browser but runs past the edge of the card on phones that draw it in a wider font. Give it more room.`;
  if (p.kind === 'cover-edge') return `${where}, ${p.a} sits outside the safe area marked on the preview, so the card edge can crowd it or cut it off on some phones.`;
  if (p.kind === 'cover-squeeze') return `In the card image, ${p.a} is squeezed to a set width with textLength. In the fonts phones use it is up to ${p.by} percent wider than that, so it can look squashed or be cut off on some phones. Give it more room without textLength, or draw the words as shapes.`;
  if (p.kind === 'cover-stretch') return `In the card image, ${p.a} is stretched to a set width with textLength. In the fonts phones use it is up to ${p.by} percent narrower than that, so it can look spread out or be cut off on some phones. Remove textLength, or draw the words as shapes.`;
  return `${where}, ${p.a || 'some text'} may not fit.`;
}

/** Same problem at several widths becomes one line listing the widths. */
export function groupCoverProblems(list) {
  const map = new Map();
  for (const p of list) {
    const key = `${p.kind}|${p.a || ''}`;
    if (!map.has(key)) map.set(key, { ...p, widths: [] });
    const g = map.get(key);
    if (!g.widths.includes(p.width)) g.widths.push(p.width);
    if (p.by && p.by > (g.by || 0)) g.by = p.by;
  }
  const order = ['cover-cut', 'cover-font', 'cover-squeeze', 'cover-stretch', 'cover-edge'];
  return [...map.values()].sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind)).map((g) => {
    g.widths.sort((x, y) => x - y);
    return { ...g, text: coverSentence(g, `${g.widths.join(', ')} px wide`) };
  });
}

const q = (s) => `"${String(s).replace(/\s+/g, ' ').trim().slice(0, 40)}"`;
const SHADOW_STYLE = '<style>:host{display:block;overflow:hidden}svg{display:block;width:100%;height:100%}</style>';
const NOT_DRAWN = 'defs,clipPath,clippath,mask,symbol,pattern,marker,metadata,title,desc';

/** The SVG with the card's shape rule: whole (meet) or filling the frame (slice), as VectorCover draws it. */
export function fitCoverSvg(svg, slice = false) {
  const par = `preserveAspectRatio="${slice ? 'xMidYMid slice' : 'xMidYMid meet'}"`;
  return String(svg || '').replace(/^\s*<\?xml[\s\S]*?\?>/, '').replace(/<svg\b[^>]*>/i, (tag) => tag.replace(/\spreserveAspectRatio\s*=\s*(["'])[^"']*\1/i, '').replace(/^<svg/i, `<svg ${par}`));
}

function shown(el, win) {
  for (let e = el; e && e.nodeType === 1; e = e.parentElement) {
    const cs = win.getComputedStyle(e);
    if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) < 0.05) return false;
  }
  return true;
}

function textLen(el) { try { return el.getComputedTextLength(); } catch { return 0; } }

/** How wide this text is with no textLength, in its own font and in each common font of its kind. */
function naturalWidths(el, win) {
  const clone = el.cloneNode(true);
  for (const e of [clone, ...clone.querySelectorAll('*')]) { e.removeAttribute('textLength'); e.removeAttribute('lengthAdjust'); }
  clone.setAttribute('visibility', 'hidden');
  clone.setAttribute('aria-hidden', 'true');
  el.parentNode.appendChild(clone);
  const own = textLen(clone);
  const list = [own];
  for (const fam of fallbackFamilies(win.getComputedStyle(el).fontFamily)) { clone.style.fontFamily = fam; list.push(textLen(clone)); }
  clone.remove();
  const good = list.filter((x) => x > 0);
  return { own, widest: good.length ? Math.max(...good) : own, narrowest: good.length ? Math.min(...good) : own };
}

/** Measure one drawn card image. Returns texts for coverTextProblems. */
export function measureCover(root, host, win) {
  const hr = host.getBoundingClientRect();
  const texts = [];
  for (const el of root.querySelectorAll('text')) {
    if (el.closest(NOT_DRAWN)) continue;
    const words = (el.textContent || '').replace(/\s+/g, ' ').trim();
    if (!words || !shown(el, win)) continue;
    const rc = el.getBoundingClientRect();
    if (!(rc.width > 0.5 && rc.height > 0.5)) continue;
    const len = textLen(el);
    const nat = naturalWidths(el, win);
    const fitted = el.hasAttribute('textLength');
    const pxPer = len > 0 ? rc.width / len : 0;
    const extra = fitted ? 0 : Math.max(0, nat.widest - len) * pxPer;
    const anchor = win.getComputedStyle(el).textAnchor || 'start';
    const grow = anchor === 'end' ? { left: extra, right: 0 } : anchor === 'middle' ? { left: extra / 2, right: extra / 2 } : { left: 0, right: extra };
    const length = fitted ? Number(el.getAttribute('textLength')) || len : 0;
    texts.push({
      label: `the text ${q(words)}`,
      rect: { left: rc.left - hr.left, top: rc.top - hr.top, right: rc.right - hr.left, bottom: rc.bottom - hr.top },
      grow,
      fit: fitted && length > 0 ? { length, widest: nat.widest, narrowest: nat.narrowest } : null,
    });
  }
  return texts;
}

/**
 * Check the text in a moving SVG card image at the seven widths. svgText: the creator's SVG, slice: the
 * card fills the frame (card design fit "cover") instead of showing the whole image.
 * Resolves { problems, lines, notes } and never throws.
 */
export async function checkCoverText({ svgText, slice = false, widths = COVER_CHECK_WIDTHS, parentDocument = globalThis.document } = {}) {
  const problems = [];
  const notes = [];
  if (!svgText) return { problems, lines: [], notes };
  if (!parentDocument || typeof parentDocument.createElement !== 'function') return { problems, lines: [], notes: ['The card image check needs a browser.'] };
  const win = parentDocument.defaultView;
  const vb = svgViewBox(svgText);
  const svg = fitCoverSvg(renderCoverSvg(svgText, { ...sampleCoverValues(svgText), ...COVER_CHECK_VALUES }, { reduced: true }), slice);
  const host = parentDocument.createElement('div');
  host.setAttribute('aria-hidden', 'true');
  host.style.cssText = 'position:fixed;left:-20000px;top:0;pointer-events:none;opacity:0';
  parentDocument.body.appendChild(host);
  try {
    try { await Promise.race([parentDocument.fonts?.ready, new Promise((r) => setTimeout(r, 1500))]); } catch { /* ignore */ }
    let anyText = false;
    for (const w of widths) {
      const cw = cardCoverWidth(w);
      const ch = Math.round((cw * 10) / 16);
      const box = parentDocument.createElement('div');
      box.style.cssText = `width:${cw}px;height:${ch}px`;
      host.appendChild(box);
      try {
        const root = box.attachShadow({ mode: 'open' });
        root.innerHTML = SHADOW_STYLE + svg;
        const texts = measureCover(root, box, win);
        if (texts.length) anyText = true;
        problems.push(...coverTextProblems({ width: w, frame: { w: cw, h: ch }, texts }));
      } catch { notes.push(`The card image could not be measured at ${w} px wide.`); } finally { box.remove(); }
    }
    if (anyText && vb && !slice && Math.abs(vb.width / vb.height - 1.6) / 1.6 > 0.02) notes.push('The card image is not 16 by 10, so the card shows it whole with a soft fill around it.');
  } finally { host.remove(); }
  const grouped = groupCoverProblems(problems);
  return { problems, lines: grouped.map((g) => g.text), notes };
}
