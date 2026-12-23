// ideChecks.js (design stream, t308u). Checks a site's own files before publish:
// links, accessibility, colour contrast, phone fit and a size budget. Pure functions, no network,
// so vitest grades them and the Checks panel runs them on every edit.

const textOf = (f) => (f && typeof f.text === 'string' ? f.text : '');
const sizeOf = (f) => (f?.bytes ? f.bytes.length : new TextEncoder().encode(textOf(f)).length);
const lineAt = (text, index) => (index < 0 ? 0 : text.slice(0, index).split('\n').length);

/** Bytes as plain words: 900 B, 12.4 KB, 3.1 MB. */
export function bytesText(n) {
  const v = Number(n) || 0;
  if (v < 1024) return `${v} B`;
  if (v < 1024 * 1024) return `${(v / 1024).toFixed(v < 10240 ? 1 : 0)} KB`;
  return `${(v / (1024 * 1024)).toFixed(1)} MB`;
}

const NAMED = { black: '#000000', white: '#ffffff', red: '#ff0000', green: '#008000', blue: '#0000ff', gray: '#808080', grey: '#808080', silver: '#c0c0c0', yellow: '#ffff00', orange: '#ffa500', purple: '#800080', navy: '#000080', teal: '#008080', maroon: '#800000', lime: '#00ff00', aqua: '#00ffff', fuchsia: '#ff00ff', olive: '#808000' };

/** Reads #rgb, #rrggbb, #rrggbbaa, rgb() and rgba() and a few colour names. Returns {r,g,b,a} or null. */
export function parseColor(v) {
  let s = String(v ?? '').trim().toLowerCase();
  if (NAMED[s]) s = NAMED[s];
  let m = s.match(/^#([0-9a-f]{3,4})$/);
  if (m) { const h = m[1]; return { r: parseInt(h[0] + h[0], 16), g: parseInt(h[1] + h[1], 16), b: parseInt(h[2] + h[2], 16), a: h[3] ? parseInt(h[3] + h[3], 16) / 255 : 1 }; }
  m = s.match(/^#([0-9a-f]{6})([0-9a-f]{2})?$/);
  if (m) { const h = m[1]; return { r: parseInt(h.slice(0, 2), 16), g: parseInt(h.slice(2, 4), 16), b: parseInt(h.slice(4, 6), 16), a: m[2] ? parseInt(m[2], 16) / 255 : 1 }; }
  m = s.match(/^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/);
  if (m) {
    let a = 1;
    if (m[4] !== undefined) a = m[4].endsWith('%') ? parseFloat(m[4]) / 100 : parseFloat(m[4]);
    return { r: Math.min(255, +m[1]), g: Math.min(255, +m[2]), b: Math.min(255, +m[3]), a };
  }
  return null;
}

const lin = (c) => { const x = c / 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; };
const lum = ({ r, g, b }) => 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);

/** WCAG contrast ratio of two colours (text over background), 1 to 21. A see-through text colour is mixed onto the background. */
export function contrastRatio(fg, bg) {
  const a = typeof fg === 'string' ? parseColor(fg) : fg;
  const b = typeof bg === 'string' ? parseColor(bg) : bg;
  if (!a || !b) return null;
  const mix = a.a < 1 ? { r: a.r * a.a + b.r * (1 - a.a), g: a.g * a.a + b.g * (1 - a.a), b: a.b * a.a + b.b * (1 - a.a) } : a;
  const L1 = lum(mix); const L2 = lum(b);
  return Math.round(((Math.max(L1, L2) + 0.05) / (Math.min(L1, L2) + 0.05)) * 100) / 100;
}

/** CSS rules as {selector, body, index} with comments removed. Nested at-rules are flattened. */
export function cssRules(css) {
  const src = String(css || '').replace(/\/\*[\s\S]*?\*\//g, (c) => ' '.repeat(c.length));
  const out = [];
  const re = /([^{}]+)\{([^{}]*)\}/g;
  let m;
  while ((m = re.exec(src))) {
    const sel = m[1].trim().replace(/^@[^{]*$/, '').trim();
    if (sel && !sel.startsWith('@')) out.push({ selector: sel, body: m[2], index: m.index + m[0].indexOf(m[1].trim()) });
  }
  return out;
}

function decls(body) {
  const o = {};
  for (const part of body.split(';')) {
    const i = part.indexOf(':');
    if (i < 0) continue;
    o[part.slice(0, i).trim().toLowerCase()] = part.slice(i + 1).replace(/!important/i, '').trim();
  }
  return o;
}

function resolveVars(v, vars, depth = 0) {
  if (depth > 6) return v;
  return String(v).replace(/var\(\s*(--[\w-]+)\s*(?:,\s*([^)]+))?\)/g, (_, n, d) => resolveVars(vars[n] ?? d ?? '', vars, depth + 1));
}

/** Colour pairs set in the same rule: text colour against a solid background. */
export function contrastPairs(css) {
  const rules = cssRules(css);
  const vars = {};
  for (const r of rules) if (/(^|,)\s*(:root|html|body)\s*($|,)/.test(r.selector)) for (const [k, v] of Object.entries(decls(r.body))) if (k.startsWith('--')) vars[k] = v;
  let pageBg = null;
  for (const r of rules) {
    if (!/(^|,)\s*(html|body|:root)\s*($|,)/.test(r.selector)) continue;
    const d = decls(r.body);
    const bg = parseColor(resolveVars(d['background-color'] || d.background || '', vars));
    if (bg && bg.a === 1) pageBg = bg;
  }
  const out = [];
  for (const r of rules) {
    const d = decls(r.body);
    if (!d.color) continue;
    const fg = resolveVars(d.color, vars);
    const bgRaw = resolveVars(d['background-color'] || d.background || '', vars);
    let bg = parseColor(bgRaw);
    if (bg && bg.a < 1) bg = null;
    if (!bg && !bgRaw && pageBg) bg = pageBg;
    if (!bg) continue;
    const ratio = contrastRatio(fg, bg);
    if (ratio === null) continue;
    const size = parseFloat(d['font-size']) || 0;
    const large = (/px$/.test(d['font-size'] || '') && size >= 24) || (/rem$/.test(d['font-size'] || '') && size >= 1.5);
    out.push({ selector: r.selector, fg, bg: `rgb(${bg.r}, ${bg.g}, ${bg.b})`, ratio, large, index: r.index });
  }
  return out;
}

function attrs(tag) {
  const o = {};
  for (const m of tag.matchAll(/([a-zA-Z_:][-\w:.]*)(?:\s*=\s*("([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g)) o[m[1].toLowerCase()] = m[3] ?? m[4] ?? m[5] ?? '';
  return o;
}

/** Every check over all files. Returns [{level:'error'|'warn'|'info', area, file, line, text}]. */
export function runChecks(files, limits = {}) {
  const out = [];
  const add = (level, area, file, text, line = 0) => out.push({ level, area, file, line, text });
  const paths = Object.keys(files || {});
  const has = (p) => paths.includes(p.replace(/^\.?\//, ''));

  if (!has('index.html')) add('error', 'Links', 'index.html', 'The page needs an index.html.');

  for (const p of paths) {
    const t = textOf(files[p]);
    if (/\.html$/i.test(p)) {
      const dir = p.includes('/') ? p.slice(0, p.lastIndexOf('/') + 1) : '';
      for (const m of t.matchAll(/(?:src|href|poster)\s*=\s*["']([^"'#?]+)/gi)) {
        const ref = m[1];
        if (/^(https?:|mailto:|data:|blob:|javascript:|\/site-sdk\/|#)/i.test(ref) || !ref.trim()) continue;
        const clean = ref.startsWith('/') ? ref.slice(1) : (dir + ref).replace(/^\.\//, '').replace(/\/\.\//g, '/');
        if (!has(clean)) add('error', 'Links', p, `${ref} is linked but is not in the files.`, lineAt(t, m.index));
      }
      for (const m of t.matchAll(/(?:src|href)\s*=\s*["'](https?:[^"']+)/gi)) add('warn', 'Links', p, `${m[1].slice(0, 80)} is outside the page. Event pages load their own files, so keep a copy under assets.`, lineAt(t, m.index));
      if (!/<html[^>]*\blang\s*=/i.test(t) && /<html/i.test(t)) add('warn', 'Accessibility', p, 'Give <html> a lang, for example lang="en", so screen readers read it right.', lineAt(t, t.search(/<html/i)));
      if (!/<meta[^>]+viewport/i.test(t)) add('warn', 'Phones', p, 'Add <meta name="viewport" content="width=device-width, initial-scale=1"> so phones show the page at full size.');
      if (!/<title>[^<]+<\/title>/i.test(t)) add('info', 'Accessibility', p, 'The page has no <title>.');
      for (const m of t.matchAll(/<img\b[^>]*>/gi)) {
        const a = attrs(m[0]);
        if (!('alt' in a)) add('warn', 'Accessibility', p, `An image (${(a.src || '').slice(0, 40) || 'no src'}) has no alt text. Use alt="" for pure decoration.`, lineAt(t, m.index));
        if (!a.width && !a.height && !/aspect-ratio/.test(a.style || '')) add('info', 'Performance', p, `Give ${(a.src || 'the image').slice(0, 40)} a width and height so the page does not jump while it loads.`, lineAt(t, m.index));
      }
      for (const m of t.matchAll(/<button\b([^>]*)>([\s\S]*?)<\/button>/gi)) {
        const a = attrs(m[1]);
        const inner = m[2].replace(/<[^>]+>/g, '').trim();
        if (!inner && !a['aria-label'] && !a.title && !a['aria-labelledby']) add('warn', 'Accessibility', p, 'A button has no text. Add words or an aria-label.', lineAt(t, m.index));
      }
      for (const m of t.matchAll(/<(input|select|textarea)\b([^>]*)>/gi)) {
        const a = attrs(m[2]);
        if (['hidden', 'submit', 'button', 'reset', 'image'].includes((a.type || '').toLowerCase())) continue;
        const labelled = a['aria-label'] || a['aria-labelledby'] || a.title || (a.id && new RegExp(`for\\s*=\\s*["']${a.id.replace(/[^\w-]/g, '')}["']`).test(t));
        if (!labelled && !/<label\b/i.test(t.slice(Math.max(0, m.index - 200), m.index))) add('warn', 'Accessibility', p, `A ${m[1].toLowerCase()} has no label. Add a <label for> or an aria-label.`, lineAt(t, m.index));
      }
      const ids = new Map();
      for (const m of t.matchAll(/\sid\s*=\s*["']([^"']+)["']/gi)) {
        if (ids.has(m[1])) add('error', 'Accessibility', p, `The id "${m[1]}" is used twice on this page.`, lineAt(t, m.index));
        ids.set(m[1], true);
      }
      let last = 0;
      for (const m of t.matchAll(/<h([1-6])\b/gi)) {
        const n = Number(m[1]);
        if (last && n > last + 1) add('info', 'Accessibility', p, `Heading h${n} follows h${last}. Skipping levels makes the outline harder to follow.`, lineAt(t, m.index));
        last = n;
      }
      for (const m of t.matchAll(/<video\b[^>]*>/gi)) {
        const a = attrs(m[0]);
        if ('autoplay' in a && !('muted' in a)) add('warn', 'Phones', p, 'A video plays by itself with sound. Phones block that, so add muted and playsinline.', lineAt(t, m.index));
        if ('autoplay' in a && !('playsinline' in a)) add('info', 'Phones', p, 'Add playsinline to the autoplay video so iPhones keep it inside the page.', lineAt(t, m.index));
      }
      for (const m of t.matchAll(/<script\b(?![^>]*\b(?:defer|async|type\s*=\s*["']module)[^>]*)[^>]*src=[^>]*>/gi)) {
        const head = t.search(/<\/head>/i);
        if (head > 0 && m.index < head && !/site-sdk/.test(m[0])) add('info', 'Performance', p, 'A script in <head> blocks the page. Add defer or move it to the end of <body>.', lineAt(t, m.index));
      }
    }
    if (/\.css$/i.test(p)) {
      for (const m of t.matchAll(/url\(\s*["']?([^"')]+)["']?\s*\)/gi)) {
        const ref = m[1].trim();
        if (/^(data:|https?:|#|blob:)/i.test(ref)) continue;
        const dir = p.includes('/') ? p.slice(0, p.lastIndexOf('/') + 1) : '';
        let clean = ref.startsWith('/') ? ref.slice(1) : dir + ref;
        while (/[^/]+\/\.\.\//.test(clean)) clean = clean.replace(/[^/]+\/\.\.\//, '');
        clean = clean.replace(/^\.\//, '');
        if (!has(clean)) add('error', 'Links', p, `${ref} is used in url() but is not in the files.`, lineAt(t, m.index));
      }
      for (const pr of contrastPairs(t)) {
        const need = pr.large ? 3 : 4.5;
        if (pr.ratio < need) add(pr.ratio < 3 ? 'error' : 'warn', 'Contrast', p, `${pr.selector.slice(0, 60)}: text ${pr.fg} on ${pr.bg} has contrast ${pr.ratio} to 1. Aim for ${need} to 1 or more.`, lineAt(t, pr.index));
      }
      for (const m of t.matchAll(/(?:^|[;{\s])(?:min-)?width\s*:\s*(\d{3,5})px/g)) {
        if (Number(m[1]) > 360) {
          const rule = cssRules(t).find((r) => r.index <= m.index && m.index <= r.index + r.selector.length + r.body.length + 2);
          if (!rule || !/max-width/.test(rule.body)) add('warn', 'Phones', p, `A fixed width of ${m[1]}px is wider than a small phone (320 to 360 px). Use max-width or a percentage.`, lineAt(t, m.index));
        }
      }
      for (const m of t.matchAll(/font-size\s*:\s*(\d+(?:\.\d+)?)px/g)) if (Number(m[1]) < 12) add('info', 'Phones', p, `Text at ${m[1]}px is hard to read on a phone. 12px is about the smallest.`, lineAt(t, m.index));
    }
    if (/\.m?js$/i.test(p)) {
      for (const m of t.matchAll(/(?:import\s[^'"]*from\s*|import\s*\(\s*)["'](\.{1,2}\/[^"']+)["']/g)) {
        const dir = p.includes('/') ? p.slice(0, p.lastIndexOf('/') + 1) : '';
        let clean = dir + m[1];
        while (/[^/]+\/\.\.\//.test(clean)) clean = clean.replace(/[^/]+\/\.\.\//, '');
        clean = clean.replace(/(^|\/)\.\//g, '$1');
        if (!has(clean)) add('error', 'Links', p, `${m[1]} is imported but is not in the files.`, lineAt(t, m.index));
      }
      for (const m of t.matchAll(/\bdocument\.write\s*\(/g)) add('info', 'Performance', p, 'document.write slows the page. Build the page with DOM calls instead.', lineAt(t, m.index));
    }
  }

  // Size budget.
  const total = paths.reduce((s, p) => s + sizeOf(files[p]), 0);
  const cap = limits.total || 0;
  if (cap && total > cap) add('error', 'Size', '', `The page is ${bytesText(total)}, over the ${bytesText(cap)} a page can be.`);
  else if (cap && total > cap * 0.8) add('warn', 'Size', '', `The page is ${bytesText(total)}, close to the ${bytesText(cap)} limit.`);
  for (const p of paths) {
    const n = sizeOf(files[p]);
    const per = typeof limits.fileLimit === 'function' ? limits.fileLimit(p) : limits.file;
    if (per && n > per) add('error', 'Size', p, `${p} is ${bytesText(n)}, over the ${bytesText(per)} one file can be.`);
    else if (/\.(png|jpe?g|gif)$/i.test(p) && n > 400 * 1024) add('info', 'Performance', p, `${p} is ${bytesText(n)}. Compress it to WebP in Assets so phones load it faster.`);
  }
  if (limits.files && paths.length > limits.files) add('error', 'Size', '', `The page has ${paths.length} files, more than ${limits.files}.`);
  return out;
}

/** Bytes per kind of file, largest first, for the budget readout. */
export function budget(files) {
  const kinds = { Code: /\.(html|css|m?js|json|txt|csv|glsl)$/i, Images: /\.(png|jpe?g|webp|gif|svg|avif)$/i, Video: /\.(mp4|webm)$/i, Sound: /\.(mp3|ogg|wav)$/i, Fonts: /\.(woff2?|ttf|otf)$/i };
  const by = {};
  const list = [];
  for (const [p, f] of Object.entries(files || {})) {
    const n = sizeOf(f);
    const k = Object.keys(kinds).find((x) => kinds[x].test(p)) || 'Other';
    by[k] = (by[k] || 0) + n;
    list.push({ path: p, bytes: n });
  }
  list.sort((a, b) => b.bytes - a.bytes);
  const total = list.reduce((s, x) => s + x.bytes, 0);
  return { total, kinds: Object.entries(by).sort((a, b) => b[1] - a[1]).map(([kind, bytes]) => ({ kind, bytes })), largest: list.slice(0, 6) };
}

export const CHECK_AREAS = ['Links', 'Accessibility', 'Contrast', 'Phones', 'Layout', 'Performance', 'Size'];

export const LAYOUT_CHECK_WIDTHS = Object.freeze([
  { id: 'phone', label: 'Phone', width: 390 },
  { id: 'tablet', label: 'Tablet', width: 768 },
  { id: 'desktop', label: 'Desktop', width: 1280 },
]);

export function widthCategory(width) {
  const w = Number(width) || 0;
  if (w <= 520) return 'Phone';
  if (w <= 960) return 'Tablet';
  return 'Desktop';
}

export function encodeFilesForLayout(files) {
  const out = {};
  const enc = new TextEncoder();
  for (const [p, f] of Object.entries(files || {})) {
    if (!f) continue;
    out[p] = f.bytes instanceof Uint8Array ? f.bytes : enc.encode(typeof f.text === 'string' ? f.text : '');
  }
  return out;
}

export function formatLayoutFindings(result) {
  const problems = Array.isArray(result?.problems) ? result.problems : [];
  const seen = new Set();
  const rows = [];
  for (const p of problems) {
    const bucket = widthCategory(p.width);
    const kind = p.kind === 'overlap'
      ? 'Overlapping elements'
      : p.kind === 'clip'
        ? 'Cut-off text'
        : 'Horizontal overflow';
    const detail = p.kind === 'overlap'
      ? (p.a || 'An element') + ' overlaps ' + (p.b || 'another element')
      : p.kind === 'clip'
        ? (p.a || 'Text') + ' is cut off inside its box'
        : (p.a || 'The page') + ' overflows sideways';
    const key = [p.page || 'index.html', p.width, p.kind, detail].join('|');
    if (seen.has(key)) continue;
    seen.add(key);
    rows.push({
      level: p.kind === 'overlap' || p.kind === 'clip' ? 'error' : 'warn',
      area: 'Layout',
      file: p.page && p.page !== 'card' ? p.page : 'index.html',
      line: 1,
      text: bucket + ' (' + p.width + ' px): ' + kind + ', ' + detail + '.',
    });
  }
  return rows;
}
