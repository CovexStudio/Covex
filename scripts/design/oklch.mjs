// oklch.mjs - the one colour-maths module the design gates share.
//
// WHY IT EXISTS. The cohesion gates all need the same three things: parse a colour written
// any way the codebase writes it, convert it to OKLCH so hues can be compared as numbers,
// and compute a WCAG contrast ratio. Three copies of that maths would drift, and a drifted
// gate is worse than no gate because it still prints a verdict.
//
// No dependencies on purpose: these gates must run in the local gate with nothing installed.

/** sRGB channel (0-255) to linear light. */
const lin = (v) => {
  const c = v / 255;
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
};

/** Linear light back to an sRGB channel (0-255), clamped. */
const unlin = (c) => {
  const v = c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
  return Math.max(0, Math.min(255, Math.round(v * 255)));
};

/** #rgb / #rrggbb / #rrggbbaa to {r,g,b} 0-255. Alpha is parsed and returned separately. */
export function parseHex(hex) {
  let h = String(hex).trim().replace(/^#/, '');
  if (h.length === 3 || h.length === 4) h = h.split('').map((c) => c + c).join('');
  if (h.length !== 6 && h.length !== 8) return null;
  const n = (i) => parseInt(h.slice(i, i + 2), 16);
  const a = h.length === 8 ? n(6) / 255 : 1;
  return { r: n(0), g: n(2), b: n(4), a };
}

/** rgb()/rgba() with comma or space syntax. */
export function parseRgb(str) {
  const m = /rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:[\s,/]+([\d.%]+))?\s*\)/i.exec(str);
  if (!m) return null;
  let a = 1;
  if (m[4] != null) a = m[4].endsWith('%') ? parseFloat(m[4]) / 100 : parseFloat(m[4]);
  return { r: +m[1], g: +m[2], b: +m[3], a };
}

/** oklch(L C H) or oklch(L C H / A); L accepts 0-1 or a percentage. */
export function parseOklch(str) {
  const m = /oklch\(\s*([\d.]+%?)\s+([\d.]+)\s+([\d.]+)(?:\s*\/\s*([\d.%]+))?\s*\)/i.exec(str);
  if (!m) return null;
  const L = m[1].endsWith('%') ? parseFloat(m[1]) / 100 : parseFloat(m[1]);
  let a = 1;
  if (m[4] != null) a = m[4].endsWith('%') ? parseFloat(m[4]) / 100 : parseFloat(m[4]);
  return { L, C: +m[2], H: +m[3], a };
}

/** Any supported notation to {L,C,H,a}, or null. */
export function toOklch(input) {
  const s = String(input).trim();
  const direct = parseOklch(s);
  if (direct) return direct;
  const rgb = s.startsWith('#') ? parseHex(s) : parseRgb(s);
  if (!rgb) return null;
  const r = lin(rgb.r), g = lin(rgb.g), b = lin(rgb.b);
  const l_ = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m_ = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s_ = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  const L = 0.2104542553 * l_ + 0.7936177850 * m_ - 0.0040720468 * s_;
  const A = 1.9779984951 * l_ - 2.4285922050 * m_ + 0.4505937099 * s_;
  const B = 0.0259040371 * l_ + 0.7827717662 * m_ - 0.8086757660 * s_;
  let H = Math.atan2(B, A) * 180 / Math.PI;
  if (H < 0) H += 360;
  return { L, C: Math.hypot(A, B), H, a: rgb.a };
}

/** OKLCH back to {r,g,b} 0-255, for contrast maths on token values written in OKLCH. */
export function oklchToRgb({ L, C, H }) {
  const h = H * Math.PI / 180;
  const A = C * Math.cos(h), B = C * Math.sin(h);
  const l_ = L + 0.3963377774 * A + 0.2158037573 * B;
  const m_ = L - 0.1055613458 * A - 0.0638541728 * B;
  const s_ = L - 0.0894841775 * A - 1.2914855480 * B;
  const l = l_ ** 3, m = m_ ** 3, s = s_ ** 3;
  return {
    r: unlin(+4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
    g: unlin(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
    b: unlin(-0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s),
  };
}

/** WCAG relative luminance from any supported notation. */
export function luminance(input) {
  const o = toOklch(input);
  if (!o) return null;
  const { r, g, b } = o.C === undefined ? o : oklchToRgb(o);
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

/** WCAG contrast ratio between two colours, or null if either is unparseable. */
export function contrast(fg, bg) {
  const a = luminance(fg), b = luminance(bg);
  if (a == null || b == null) return null;
  const hi = Math.max(a, b), lo = Math.min(a, b);
  return (hi + 0.05) / (lo + 0.05);
}

/** Shortest angular distance between two hues, in degrees (0-180). */
export function hueDelta(h1, h2) {
  const d = Math.abs(((h1 - h2) % 360 + 360) % 360);
  return d > 180 ? 360 - d : d;
}

export const fmt = (o) => `oklch(${o.L.toFixed(4)} ${o.C.toFixed(4)} ${o.H.toFixed(1)})`;
