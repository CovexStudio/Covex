// ideStyle.js. Pure CSS and SVG writers behind the Studio style tools. Each one
// turns the creator's own choices into plain CSS text that goes into their file. No presets.
const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, Number.isFinite(Number(n)) ? Number(n) : lo));
const r2 = (n) => Math.round(n * 100) / 100;

export function hexToRgb(hex) {
  const h = String(hex || '').replace('#', '').trim();
  const full = h.length === 3 ? h.split('').map((c) => c + c).join('') : h.slice(0, 6);
  if (!/^[0-9a-f]{6}$/i.test(full)) return { r: 0, g: 0, b: 0 };
  return { r: parseInt(full.slice(0, 2), 16), g: parseInt(full.slice(2, 4), 16), b: parseInt(full.slice(4, 6), 16) };
}

export function rgbToHsl({ r, g, b }) {
  const R = r / 255; const G = g / 255; const B = b / 255;
  const max = Math.max(R, G, B); const min = Math.min(R, G, B);
  const l = (max + min) / 2;
  if (max === min) return { h: 0, s: 0, l: Math.round(l * 100) };
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h = max === R ? (G - B) / d + (G < B ? 6 : 0) : max === G ? (B - R) / d + 2 : (R - G) / d + 4;
  h /= 6;
  return { h: Math.round(h * 360), s: Math.round(s * 100), l: Math.round(l * 100) };
}

/** One color as CSS: format hex, rgb or hsl, alpha 0 to 1. */
export function colorCss(hex, alpha = 1, format = 'hex') {
  const a = r2(clamp(alpha, 0, 1));
  const rgb = hexToRgb(hex);
  if (format === 'rgb') return a < 1 ? `rgb(${rgb.r} ${rgb.g} ${rgb.b} / ${a})` : `rgb(${rgb.r} ${rgb.g} ${rgb.b})`;
  if (format === 'hsl') { const h = rgbToHsl(rgb); return a < 1 ? `hsl(${h.h} ${h.s}% ${h.l}% / ${a})` : `hsl(${h.h} ${h.s}% ${h.l}%)`; }
  const base = `#${[rgb.r, rgb.g, rgb.b].map((n) => n.toString(16).padStart(2, '0')).join('')}`;
  return a < 1 ? `${base}${Math.round(a * 255).toString(16).padStart(2, '0')}` : base;
}

/** A gradient: kind linear, radial or conic; stops [{ color, alpha, at }] with at 0 to 100. */
export function gradientCss({ kind = 'linear', angle = 180, shape = 'circle', x = 50, y = 50, repeat = false, stops = [] }) {
  const list = (stops.length ? stops : [{ color: '#000000', alpha: 1, at: 0 }, { color: '#ffffff', alpha: 1, at: 100 }])
    .map((s) => `${colorCss(s.color, s.alpha ?? 1, (s.alpha ?? 1) < 1 ? 'rgb' : 'hex')} ${clamp(s.at, 0, 100)}%`).join(', ');
  const pre = repeat ? 'repeating-' : '';
  if (kind === 'radial') return `${pre}radial-gradient(${shape === 'ellipse' ? 'ellipse' : 'circle'} at ${clamp(x, 0, 100)}% ${clamp(y, 0, 100)}%, ${list})`;
  if (kind === 'conic') return `${pre}conic-gradient(from ${clamp(angle, -360, 360)}deg at ${clamp(x, 0, 100)}% ${clamp(y, 0, 100)}%, ${list})`;
  return `${pre}linear-gradient(${clamp(angle, -360, 360)}deg, ${list})`;
}

/** CSS custom properties for a palette the creator names: [{ name, color, alpha }]. */
export function paletteCss(rows) {
  const lines = (rows || []).filter((r) => /^[a-z][a-z0-9-]{0,30}$/i.test(String(r.name || ''))).map((r) => `  --${r.name}: ${colorCss(r.color, r.alpha ?? 1, (r.alpha ?? 1) < 1 ? 'rgb' : 'hex')};`);
  return `:root {\n${lines.join('\n')}\n}\n`;
}

export const FONT_STACKS = Object.freeze([
  ['System UI', 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif'],
  ['Humanist sans', '"Gill Sans", "Gill Sans MT", Calibri, "Trebuchet MS", sans-serif'],
  ['Geometric sans', 'Futura, "Century Gothic", "Avenir Next", Avenir, sans-serif'],
  ['Neo grotesque', '"Helvetica Neue", Helvetica, Arial, "Nimbus Sans", sans-serif'],
  ['Rounded sans', '"SF Pro Rounded", "Hiragino Maru Gothic ProN", Quicksand, Comfortaa, Manjari, "Arial Rounded MT Bold", sans-serif'],
  ['Condensed sans', '"Arial Narrow", "Roboto Condensed", "Helvetica Neue Condensed", "Liberation Sans Narrow", sans-serif'],
  ['Transitional serif', 'Charter, "Bitstream Charter", "Sitka Text", Cambria, serif'],
  ['Old style serif', '"Iowan Old Style", "Palatino Linotype", Palatino, "URW Palladio L", P052, serif'],
  ['Didone serif', 'Didot, "Bodoni MT", "Noto Serif Display", "URW Palladio L", P052, serif'],
  ['Slab serif', 'Rockwell, "Rockwell Nova", "Roboto Slab", "DejaVu Serif", serif'],
  ['Monospace code', 'ui-monospace, "Cascadia Code", "Source Code Pro", Menlo, Consolas, "DejaVu Sans Mono", monospace'],
  ['Monospace slab', '"Nimbus Mono PS", "Courier New", Courier, monospace'],
  ['Handwritten', '"Segoe Print", "Bradley Hand", Chilanka, TSCu_Comic, casual, cursive'],
  ['Script', '"Snell Roundhand", "Brush Script MT", "URW Chancery L", cursive'],
  ['Display heavy', 'Impact, Haettenschweiler, "Arial Narrow Bold", "Franklin Gothic Bold", sans-serif'],
  ['Industrial', 'Bahnschrift, "DIN Alternate", "Franklin Gothic Medium", "Liberation Sans Narrow", sans-serif'],
  ['Antique', 'Copperplate, "Copperplate Gothic Light", fantasy'],
  ['Emoji', '"Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji", sans-serif'],
]);

const FONT_FORMATS = { woff2: 'woff2', woff: 'woff', ttf: 'truetype', otf: 'opentype' };
export const isFontFile = (p) => Object.prototype.hasOwnProperty.call(FONT_FORMATS, String(p).split('.').pop().toLowerCase());

/** @font-face for a font file in the bundle. cssPath is the path of the CSS file that will hold it. */
export function fontFaceCss({ family, file, weight = '400', style = 'normal', cssPath = 'style.css', display = 'swap' }) {
  const ext = String(file).split('.').pop().toLowerCase();
  const up = String(cssPath).split('/').length - 1;
  const url = `${'../'.repeat(up)}${file}`;
  const fam = String(family || 'My font').replace(/["\\<>]/g, '');
  return `@font-face {\n  font-family: "${fam}";\n  src: url("${url}") format("${FONT_FORMATS[ext] || 'woff2'}");\n  font-weight: ${weight};\n  font-style: ${style === 'italic' ? 'italic' : 'normal'};\n  font-display: ${display};\n}\n`;
}

/** Type settings as declarations. */
export function typeCss({ family = '', weight = 400, size = 16, unit = 'px', fluidMax = 0, tracking = 0, leading = 1.4, transform = 'none', italic = false, shadow = null, stroke = null }) {
  const out = [];
  if (family) out.push(`font-family: ${family};`);
  out.push(`font-weight: ${clamp(weight, 1, 1000)};`);
  if (fluidMax && Number(fluidMax) > Number(size)) out.push(`font-size: clamp(${size}${unit}, ${r2((Number(size) + Number(fluidMax)) / 2 / 16 * 4)}vw, ${fluidMax}${unit});`);
  else out.push(`font-size: ${size}${unit};`);
  out.push(`letter-spacing: ${r2(tracking)}em;`);
  out.push(`line-height: ${r2(leading)};`);
  if (transform !== 'none') out.push(`text-transform: ${transform};`);
  if (italic) out.push('font-style: italic;');
  if (shadow) out.push(`text-shadow: ${shadow.x}px ${shadow.y}px ${shadow.blur}px ${colorCss(shadow.color, shadow.alpha ?? 1, 'rgb')};`);
  if (stroke && Number(stroke.width) > 0) out.push(`-webkit-text-stroke: ${stroke.width}px ${colorCss(stroke.color, stroke.alpha ?? 1, 'rgb')};`);
  return out.join('\n');
}

/** Points of a regular polygon or a star, in percent of the box, starting at the top. */
export function shapePoints({ sides = 6, star = false, inner = 50, rotate = 0 }) {
  const n = Math.round(clamp(sides, 3, 64));
  const count = star ? n * 2 : n;
  const pts = [];
  for (let i = 0; i < count; i += 1) {
    const rad = star && i % 2 ? clamp(inner, 5, 100) / 100 : 1;
    const a = ((i / count) * 360 + Number(rotate) - 90) * (Math.PI / 180);
    pts.push([r2(50 + 50 * rad * Math.cos(a)), r2(50 + 50 * rad * Math.sin(a))]);
  }
  return pts;
}

export function clipPathCss(shape) {
  if (shape.kind === 'circle') return `clip-path: circle(${clamp(shape.r ?? 50, 0, 100)}% at ${clamp(shape.x ?? 50, 0, 100)}% ${clamp(shape.y ?? 50, 0, 100)}%);`;
  if (shape.kind === 'ellipse') return `clip-path: ellipse(${clamp(shape.rx ?? 50, 0, 100)}% ${clamp(shape.ry ?? 35, 0, 100)}% at 50% 50%);`;
  if (shape.kind === 'inset') return `clip-path: inset(${clamp(shape.inset ?? 10, 0, 50)}% round ${clamp(shape.round ?? 0, 0, 500)}px);`;
  return `clip-path: polygon(${shapePoints(shape).map(([x, y]) => `${x}% ${y}%`).join(', ')});`;
}

/** The same polygon or star as an SVG path in a 100 by 100 viewBox. */
export function svgPath(shape) {
  const p = shapePoints(shape);
  return `<svg viewBox="0 0 100 100" xmlns="http://www.w3.org/2000/svg"><path d="M${p.map(([x, y]) => `${x} ${y}`).join(' L')} Z" /></svg>`;
}

export const BLEND_MODES = Object.freeze(['normal', 'multiply', 'screen', 'overlay', 'darken', 'lighten', 'color-dodge', 'color-burn', 'hard-light', 'soft-light', 'difference', 'exclusion', 'hue', 'saturation', 'color', 'luminosity', 'plus-lighter']);

/** Box effects as declarations: radius corners, border, shadow, transform, filter, blend, mask, opacity. */
export function boxCss(o = {}) {
  const out = [];
  const c = o.radius;
  if (c) out.push(c.tl === c.tr && c.tr === c.br && c.br === c.bl ? `border-radius: ${c.tl}${c.unit || 'px'};` : `border-radius: ${c.tl}${c.unit || 'px'} ${c.tr}${c.unit || 'px'} ${c.br}${c.unit || 'px'} ${c.bl}${c.unit || 'px'};`);
  if (o.border && Number(o.border.width) > 0) out.push(`border: ${o.border.width}px ${o.border.style || 'solid'} ${colorCss(o.border.color, o.border.alpha ?? 1, 'rgb')};`);
  if (o.shadows?.length) out.push(`box-shadow: ${o.shadows.map((s) => `${s.inset ? 'inset ' : ''}${s.x}px ${s.y}px ${s.blur}px ${s.spread}px ${colorCss(s.color, s.alpha ?? 1, 'rgb')}`).join(', ')};`);
  const t = o.transform;
  if (t) {
    const parts = [];
    if (Number(t.x) || Number(t.y)) parts.push(`translate(${t.x || 0}px, ${t.y || 0}px)`);
    if (Number(t.rotate)) parts.push(`rotate(${t.rotate}deg)`);
    if (t.scale !== undefined && Number(t.scale) !== 1) parts.push(`scale(${t.scale})`);
    if (Number(t.skewX) || Number(t.skewY)) parts.push(`skew(${t.skewX || 0}deg, ${t.skewY || 0}deg)`);
    if (Number(t.perspective)) parts.unshift(`perspective(${t.perspective}px)`);
    if (Number(t.rotateY)) parts.push(`rotateY(${t.rotateY}deg)`);
    if (parts.length) out.push(`transform: ${parts.join(' ')};`);
  }
  const f = o.filter;
  if (f) {
    const parts = [];
    if (Number(f.blur)) parts.push(`blur(${f.blur}px)`);
    if (f.brightness !== undefined && Number(f.brightness) !== 100) parts.push(`brightness(${f.brightness}%)`);
    if (f.contrast !== undefined && Number(f.contrast) !== 100) parts.push(`contrast(${f.contrast}%)`);
    if (f.saturate !== undefined && Number(f.saturate) !== 100) parts.push(`saturate(${f.saturate}%)`);
    if (Number(f.hue)) parts.push(`hue-rotate(${f.hue}deg)`);
    if (parts.length) out.push(`${f.backdrop ? 'backdrop-filter' : 'filter'}: ${parts.join(' ')};`);
  }
  if (o.blend && o.blend !== 'normal' && BLEND_MODES.includes(o.blend)) out.push(`mix-blend-mode: ${o.blend};`);
  if (o.mask) out.push(`mask-image: linear-gradient(${clamp(o.mask.angle ?? 180, -360, 360)}deg, #000 ${clamp(o.mask.from ?? 60, 0, 100)}%, transparent ${clamp(o.mask.to ?? 100, 0, 100)}%);`);
  if (o.opacity !== undefined && Number(o.opacity) !== 1) out.push(`opacity: ${r2(clamp(o.opacity, 0, 1))};`);
  return out.join('\n');
}

/** A keyframes block and the animation declaration that plays it. */
export function animationCss({ name = 'move', duration = 1.2, easing = 'ease-in-out', delay = 0, count = 'infinite', direction = 'alternate', from = {}, to = {} }) {
  const id = String(name).replace(/[^A-Za-z0-9_-]/g, '') || 'move';
  const frame = (s) => {
    const parts = [];
    const t = [];
    if (Number(s.x) || Number(s.y)) t.push(`translate(${s.x || 0}px, ${s.y || 0}px)`);
    if (Number(s.rotate)) t.push(`rotate(${s.rotate}deg)`);
    if (s.scale !== undefined && Number(s.scale) !== 1) t.push(`scale(${s.scale})`);
    parts.push(`transform: ${t.length ? t.join(' ') : 'none'};`);
    parts.push(`opacity: ${r2(clamp(s.opacity ?? 1, 0, 1))};`);
    return parts.join(' ');
  };
  const n = count === 'infinite' ? 'infinite' : Math.max(1, Math.round(Number(count) || 1));
  return `@keyframes ${id} {\n  from { ${frame(from)} }\n  to { ${frame(to)} }\n}\n\n/* on the element */\nanimation: ${id} ${r2(clamp(duration, 0.05, 600))}s ${easing} ${r2(clamp(delay, 0, 600))}s ${n} ${direction};\n`;
}
