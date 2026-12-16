// ideTokens.js. Style > Tokens: read and change CSS custom properties in place.
// The CSS files are the source of truth. Tokens are read from them on every render, so a change in the
// code shows here at once, and a change here writes only that one value back into the file.

const NAME = /^--[A-Za-z0-9_-]+/;

/** The CSS with every comment replaced by spaces, so positions stay the same. */
export function blankComments(css) {
  return String(css || '').replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '));
}

/** Every custom property declaration: { name, value, selector, media, start, end, line }. */
export function readTokens(css) {
  const src = String(css || '');
  const t = blankComments(src);
  const out = [];
  const stack = [];
  let seg = 0;
  for (let i = 0; i < t.length; i += 1) {
    const ch = t[i];
    if (ch === '"' || ch === "'") { const q = ch; i += 1; while (i < t.length && t[i] !== q) { if (t[i] === '\\') i += 1; i += 1; } continue; }
    if (ch === '{') { stack.push(t.slice(seg, i).trim().replace(/\s+/g, ' ')); seg = i + 1; continue; }
    if (ch === '}') { stack.pop(); seg = i + 1; continue; }
    if (ch === ';') { seg = i + 1; continue; }
    if (ch !== '-' || t[i + 1] !== '-' || !stack.length) continue;
    if (t.slice(seg, i).trim() !== '') continue; // only at the start of a declaration
    const m = NAME.exec(t.slice(i));
    if (!m) continue;
    let j = i + m[0].length;
    while (j < t.length && /\s/.test(t[j])) j += 1;
    if (t[j] !== ':') continue;
    j += 1;
    let k = j; let depth = 0;
    while (k < t.length) {
      const c = t[k];
      if (c === '"' || c === "'") { const q = c; k += 1; while (k < t.length && t[k] !== q) { if (t[k] === '\\') k += 1; k += 1; } k += 1; continue; }
      if (c === '(' || c === '[') depth += 1;
      else if (c === ')' || c === ']') depth -= 1;
      else if ((c === ';' || c === '}' || c === '{') && depth <= 0) break;
      k += 1;
    }
    const raw = src.slice(j, k);
    const lead = raw.length - raw.trimStart().length;
    const value = raw.trim();
    const start = j + lead;
    out.push({ name: m[0], value, selector: stack[stack.length - 1], media: stack.slice(0, -1).join(' '), start, end: start + value.length, line: src.slice(0, i).split('\n').length });
    i = k - 1;
  }
  return out;
}

/** A value that is safe to write between a colon and a semicolon. */
export function cleanValue(v) {
  return String(v ?? '').replace(/[;{}\n\r]/g, ' ').replace(/\s+/g, ' ').trim();
}

export function cleanName(n) {
  const s = String(n || '').trim().replace(/^-*/, '').replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '');
  return s ? '--' + s : '';
}

/** Writes one token's value back where it stands. The token is found again if the text moved. */
export function setToken(css, tok, value) {
  const src = String(css || '');
  const v = cleanValue(value);
  let at = tok;
  if (src.slice(tok.start, tok.end) !== tok.value) {
    const all = readTokens(src).filter((x) => x.name === tok.name && x.selector === tok.selector && x.media === tok.media);
    at = all[0];
    if (!at) return src;
  }
  return src.slice(0, at.start) + v + src.slice(at.end);
}

/** Adds a token to the first top level :root rule, or a new :root rule at the top. */
export function addToken(css, name, value) {
  const src = String(css || '');
  const n = cleanName(name);
  const v = cleanValue(value);
  if (!n || !v) return src;
  const same = readTokens(src).find((x) => x.name === n && x.selector === ':root' && !x.media);
  if (same) return setToken(src, same, v);
  const t = blankComments(src);
  let depth = 0; let pre = 0;
  for (let i = 0; i < t.length; i += 1) {
    const c = t[i];
    if (c === '{') {
      if (depth === 0 && t.slice(pre, i).trim() === ':root') return src.slice(0, i + 1) + '\n  ' + n + ': ' + v + ';' + src.slice(i + 1);
      depth += 1;
    } else if (c === '}') { depth = Math.max(0, depth - 1); if (depth === 0) pre = i + 1; } else if (c === ';' && depth === 0) pre = i + 1;
  }
  return ':root {\n  ' + n + ': ' + v + ';\n}\n\n' + src;
}

const NAMED = { black: '#000000', white: '#ffffff', red: '#ff0000', green: '#008000', blue: '#0000ff', yellow: '#ffff00', orange: '#ffa500', purple: '#800080', gray: '#808080', grey: '#808080', transparent: '#000000' };
const hx = (n) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0');

/** The #rrggbb a color picker can show for this value, or '' when it is not a plain color. */
export function colorHex(value) {
  const v = String(value || '').trim().toLowerCase();
  let m = /^#([0-9a-f]{3,4})$/.exec(v);
  if (m) return '#' + m[1].slice(0, 3).split('').map((c) => c + c).join('');
  m = /^#([0-9a-f]{6})([0-9a-f]{2})?$/.exec(v);
  if (m) return '#' + m[1];
  m = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/.exec(v);
  if (m) return '#' + hx(+m[1]) + hx(+m[2]) + hx(+m[3]);
  m = /^hsla?\(\s*([\d.]+)(?:deg)?[\s,]+([\d.]+)%[\s,]+([\d.]+)%(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/.exec(v);
  if (m) {
    const h = (+m[1] % 360) / 360; const s = +m[2] / 100; const l = +m[3] / 100;
    const f = (n) => { const k = (n + h * 12) % 12; const a = s * Math.min(l, 1 - l); return l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1)); };
    return '#' + hx(f(0) * 255) + hx(f(8) * 255) + hx(f(4) * 255);
  }
  return NAMED[v] && v !== 'transparent' ? NAMED[v] : '';
}

/** The value with a new color, keeping its alpha when it had one. */
export function withColor(value, hex) {
  const v = String(value || '').trim().toLowerCase();
  const h = String(hex || '').toLowerCase();
  if (!/^#[0-9a-f]{6}$/.test(h)) return value;
  let m = /^#[0-9a-f]{6}([0-9a-f]{2})$/.exec(v);
  if (m) return h + m[1];
  m = /^rgba?\(.*?[,/]\s*([\d.]+%?)\s*\)$/.exec(v);
  if (m && /^rgba?\(\s*[\d.]+[\s,]+[\d.]+[\s,]+[\d.]+\s*[,/]/.test(v)) {
    const r = parseInt(h.slice(1, 3), 16); const g = parseInt(h.slice(3, 5), 16); const b = parseInt(h.slice(5, 7), 16);
    return 'rgb(' + r + ' ' + g + ' ' + b + ' / ' + m[1] + ')';
  }
  return h;
}

/** A length a slider can move: { n, unit, max, step }, or null. */
export function lengthOf(value) {
  const m = /^(-?[\d.]+)(px|rem|em|%|vw|vh|vmin|vmax|ch|deg|s|ms)$/.exec(String(value || '').trim());
  if (!m || !Number.isFinite(+m[1])) return null;
  const unit = m[2];
  const max = { px: 160, rem: 10, em: 10, '%': 100, vw: 100, vh: 100, vmin: 100, vmax: 100, ch: 120, deg: 360, s: 10, ms: 4000 }[unit];
  const step = ['rem', 'em', 's'].includes(unit) ? 0.05 : 1;
  return { n: +m[1], unit, max: Math.max(max, Math.abs(+m[1])), step };
}

export function kindOf(value) {
  if (colorHex(value)) return 'color';
  if (lengthOf(value)) return 'length';
  if (/^-?[\d.]+$/.test(String(value).trim())) return 'number';
  if (/gradient\(/i.test(value)) return 'gradient';
  if (/["']|serif|sans|mono|system-ui/i.test(value)) return 'font';
  return 'other';
}

const esc = (s) => s.replace(/[.*+?^$()|[\]\\]/g, '\\$&');
/** How many times the project reads this token: var(--name ...) in any text file, or by name from code. */
export function usesOf(files, name) {
  const re = new RegExp('var\\(\\s*' + esc(name) + '(?![A-Za-z0-9_-])|["\']' + esc(name) + '["\']', 'g');
  let n = 0;
  for (const [p, f] of Object.entries(files || {})) {
    if (f?.bytes || !/\.(css|html|m?js|svg|json)$/i.test(p)) continue;
    n += (String(f.text || '').match(re) || []).length;
  }
  return n;
}
