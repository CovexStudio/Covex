// eventTheme.js (grokbot3 CS-30 R3, CC-51 shell spec). A creator site can ask for the integrated
// layout and give its own colours and type. Covex checks every value, and a theme whose text is
// hard to read on its background (under 4.5:1) falls back to the Covex dark theme.
export const THEME_KEYS = Object.freeze(['bg', 'surface', 'text', 'muted', 'accent', 'line', 'font', 'radius']);
export const DEFAULT_THEME = Object.freeze({ bg: '#05070a', surface: '#0d1115', text: '#f7f8fa', muted: '#9fb0aa', accent: '#49eacb', line: 'rgba(255,255,255,0.10)', font: 'sans', radius: 14 });
const FONTS = { sans: 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif', serif: 'Charter, "Iowan Old Style", Georgia, Cambria, serif', mono: 'ui-monospace, "Cascadia Code", Menlo, Consolas, monospace' };

export function parseColor(v) {
  const s = String(v || '').trim().toLowerCase();
  let m = /^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/.exec(s);
  if (m) {
    const h = m[1].length === 3 ? m[1].split('').map((c) => c + c).join('') : m[1];
    return { css: `#${h}`, r: parseInt(h.slice(0, 2), 16), g: parseInt(h.slice(2, 4), 16), b: parseInt(h.slice(4, 6), 16), a: h.length === 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1 };
  }
  m = /^rgba?\(\s*(\d{1,3})\s*[, ]\s*(\d{1,3})\s*[, ]\s*(\d{1,3})\s*(?:[,/]\s*(0|1|0?\.\d+|\d{1,3}%))?\s*\)$/.exec(s);
  if (m) {
    const [r, g, b] = [m[1], m[2], m[3]].map(Number);
    if ([r, g, b].some((n) => n > 255)) return null;
    const a = m[4] === undefined ? 1 : m[4].endsWith('%') ? Number(m[4].slice(0, -1)) / 100 : Number(m[4]);
    if (!(a >= 0 && a <= 1)) return null;
    return { css: a < 1 ? `rgba(${r},${g},${b},${a})` : `rgb(${r},${g},${b})`, r, g, b, a };
  }
  return null;
}

const lum = ({ r, g, b }) => {
  const f = (c) => { const x = c / 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
};
export function contrast(a, b) {
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
}

/** "bg=#100d0a; text=#f1e8d6; font=serif; radius=14" or an object -> { theme, fellBack, problems }. */
export function readTheme(input) {
  const raw = {};
  if (typeof input === 'string') {
    for (const part of input.split(';')) {
      const i = part.indexOf('=');
      if (i > 0) raw[part.slice(0, i).trim().toLowerCase()] = part.slice(i + 1).trim();
    }
  } else if (input && typeof input === 'object') {
    for (const k of Object.keys(input)) raw[String(k).toLowerCase()] = input[k];
  }
  const theme = { ...DEFAULT_THEME };
  const problems = [];
  for (const k of ['bg', 'surface', 'text', 'muted', 'accent', 'line']) {
    if (raw[k] === undefined) continue;
    const c = parseColor(raw[k]);
    if (c) theme[k] = c.css; else problems.push(`${k} is not a colour`);
  }
  if (raw.font !== undefined) { if (FONTS[String(raw.font).toLowerCase()]) theme.font = String(raw.font).toLowerCase(); else problems.push('font is sans, serif or mono'); }
  if (raw.radius !== undefined) { const n = Number(raw.radius); if (Number.isFinite(n) && n >= 0 && n <= 28) theme.radius = Math.round(n); else problems.push('radius is 0 to 28'); }
  const bg = parseColor(theme.bg); const tx = parseColor(theme.text);
  if (!bg || !tx || bg.a < 1 || contrast(bg, tx) < 4.5) return { theme: { ...DEFAULT_THEME }, fellBack: true, problems: [...problems, 'text on bg is under 4.5:1, so the Covex theme is used'] };
  return { theme, fellBack: false, problems };
}

/** CSS custom properties for the page around the frame and for Covex sheets. */
export function themeVars(theme) {
  const t = { ...DEFAULT_THEME, ...(theme || {}) };
  return { '--ev-bg': t.bg, '--ev-surface': t.surface, '--ev-text': t.text, '--ev-muted': t.muted, '--ev-accent': t.accent, '--ev-line': t.line, '--ev-font': FONTS[t.font] || FONTS.sans, '--ev-radius': `${t.radius}px` };
}

export const layoutOf = (v) => (String(v || '').trim().toLowerCase() === 'integrated' ? 'integrated' : 'plain');
export const DETAIL_PARTS = Object.freeze({ code: 'code', rules: 'rules', steps: 'rules', coins: 'coins', history: 'history' });
