export function rng(seedText) {
  let h = 1779033703 ^ String(seedText).length;
  for (let i = 0; i < String(seedText).length; i += 1) { h = Math.imul(h ^ String(seedText).charCodeAt(i), 3432918353); h = (h << 13) | (h >>> 19); }
  let a = h >>> 0;
  return () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
const round = (x, n = 3) => Number(x.toFixed(n));

function oklabToLinear(L, a, b) {
  const l_ = L + 0.3963377774 * a + 0.2158037573 * b;
  const m_ = L - 0.1055613458 * a - 0.0638541728 * b;
  const s_ = L - 0.0894841775 * a - 1.291485548 * b;
  const l = l_ ** 3; const m = m_ ** 3; const s = s_ ** 3;
  return [4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s, -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s];
}
const gam = (x) => (x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055);
const lin = (x) => (x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4);

export function oklchToRgb(L, C, h) {
  let c = C;
  for (let k = 0; k < 40; k += 1) {
    const r = (h * Math.PI) / 180;
    const rgb = oklabToLinear(L, c * Math.cos(r), c * Math.sin(r));
    if (rgb.every((v) => v >= -0.0005 && v <= 1.0005)) return rgb.map((v) => clamp(gam(clamp(v, 0, 1)), 0, 1));
    c *= 0.9;
  }
  return [L, L, L];
}

export function hex(rgb) { return '#' + rgb.map((v) => Math.round(clamp(v, 0, 1) * 255).toString(16).padStart(2, '0')).join(''); }
export function okHex(L, C, h) { return hex(oklchToRgb(L, C, h)); }
export function hexRgb(h) { const m = /^#?([0-9a-f]{6})$/i.exec(String(h || '').trim()); if (!m) return [0, 0, 0]; const n = parseInt(m[1], 16); return [(n >> 16) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255]; }

export function hexOklch(h) {
  const [r, g, b] = hexRgb(h).map(lin);
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  const L = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
  const A = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const B = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  return { L, C: Math.hypot(A, B), h: ((Math.atan2(B, A) * 180) / Math.PI + 360) % 360 };
}

export function luminance(h) { const [r, g, b] = hexRgb(h).map(lin); return 0.2126 * r + 0.7152 * g + 0.0722 * b; }
export function contrast(a, b) { const x = luminance(a); const y = luminance(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); }

export function apca(text, bg) {
  const Y = (h) => { const [r, g, b] = hexRgb(h).map((v) => v ** 2.4); let y = 0.2126729 * r + 0.7151522 * g + 0.072175 * b; if (y < 0.022) y += (0.022 - y) ** 1.414; return y; };
  const yt = Y(text); const yb = Y(bg);
  let s;
  if (yb > yt) { s = (yb ** 0.56 - yt ** 0.57) * 1.14; s = s < 0.1 ? 0 : s - 0.027; } else { s = (yb ** 0.65 - yt ** 0.62) * 1.14; s = s > -0.1 ? 0 : s + 0.027; }
  return Math.round(s * 100);
}

export const MOODS = ['calm', 'bold', 'playful', 'precise', 'warm', 'icy', 'raw', 'luxe', 'organic', 'retro future', 'brutal', 'dreamy'];
const MOOD_HUE = { calm: 200, bold: 12, playful: 300, precise: 220, warm: 40, icy: 195, raw: 25, luxe: 75, organic: 135, 'retro future': 285, brutal: 0, dreamy: 265 };
export const HARMONIES = [['analog', 'Neighbours'], ['complement', 'Opposite'], ['triad', 'Triangle'], ['split', 'Split'], ['mono', 'One hue']];
export const TEXTURES = [['none', 'Clean'], ['grain', 'Grain'], ['dots', 'Dot grid'], ['lines', 'Scan lines'], ['mesh', 'Soft mesh']];
export const LAYOUTS = [['editorial', 'Editorial columns'], ['bento', 'Bento grid'], ['stage', 'Full stage'], ['rail', 'Side rail'], ['stack', 'Single column']];

export const STACKS = [
  ['Neo grotesque', '"Helvetica Neue", Helvetica, Arial, "Nimbus Sans", sans-serif', 'sans'],
  ['Geometric sans', 'Futura, "Century Gothic", "Avenir Next", Avenir, sans-serif', 'sans'],
  ['Humanist sans', '"Gill Sans", "Gill Sans MT", Calibri, "Trebuchet MS", sans-serif', 'sans'],
  ['System UI', 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif', 'sans'],
  ['Rounded sans', '"SF Pro Rounded", "Hiragino Maru Gothic ProN", Quicksand, Comfortaa, "Arial Rounded MT Bold", sans-serif', 'round'],
  ['Condensed sans', '"Arial Narrow", "Roboto Condensed", "Helvetica Neue Condensed", "Liberation Sans Narrow", sans-serif', 'condensed'],
  ['Didone serif', 'Didot, "Bodoni MT", "Noto Serif Display", "URW Palladio L", P052, serif', 'serif'],
  ['Old style serif', '"Iowan Old Style", "Palatino Linotype", Palatino, "URW Palladio L", P052, serif', 'serif'],
  ['Transitional serif', 'Charter, "Bitstream Charter", "Sitka Text", Cambria, serif', 'serif'],
  ['Slab serif', 'Rockwell, "Rockwell Nova", "Roboto Slab", "DejaVu Serif", serif', 'slab'],
  ['Monospace', 'ui-monospace, "Cascadia Code", "Source Code Pro", Menlo, Consolas, "DejaVu Sans Mono", monospace', 'mono'],
];
const PAIRS = { calm: [7, 2], bold: [5, 0], playful: [4, 1], precise: [0, 10], warm: [7, 2], icy: [1, 3], raw: [10, 0], luxe: [6, 8], organic: [8, 2], 'retro future': [5, 10], brutal: [9, 10], dreamy: [6, 1] };
export const RATIOS = [['1.2', 'Minor third'], ['1.25', 'Major third'], ['1.333', 'Perfect fourth'], ['1.414', 'Augmented fourth'], ['1.5', 'Perfect fifth'], ['1.618', 'Golden']];

export function fontsIn(files) {
  const seen = new Set();
  return Object.keys(files || {}).filter((p) => /\.(woff2?)$/i.test(p)).sort().map((p) => {
    const family = p.split('/').pop().replace(/\.woff2?$/i, '').replace(/[-_]+/g, ' ').trim() || 'Your font';
    const name = seen.has(family.toLowerCase()) ? family + ' (' + p + ')' : family;
    seen.add(family.toLowerCase());
    return { name, path: p, stack: '"' + name + '", system-ui, sans-serif', kind: 'yours' };
  });
}

export function newArt({ seed, moods = ['calm'], energy = 50, density = 50, corners = 40, contrastBoost = 50, harmony = '', texture = '', layout = '' }) {
  const R = rng(seed + '|' + moods.join(','));
  const base = moods.length ? moods.reduce((s, m) => s + (MOOD_HUE[m] ?? 200), 0) / moods.length : 200;
  const hue = (base + (R() - 0.5) * 70 + 360) % 360;
  const harm = harmony || ['analog', 'complement', 'triad', 'split', 'mono'][Math.floor(R() * 5)];
  const off = { analog: 34, complement: 180, triad: 120, split: 150, mono: 0 }[harm];
  const hue2 = (hue + off * (R() > 0.5 ? 1 : -1) + 360) % 360;
  const e = energy / 100; const d = density / 100;
  const chroma = 0.09 + e * 0.13;
  const bgL = 0.11 + R() * 0.05;
  const tint = 0.008 + R() * 0.022;
  let accentL = 0.72 + e * 0.1;
  const tokens = {
    bg: okHex(bgL, tint, hue),
    surface: okHex(bgL + 0.035, tint * 1.2, hue),
    raised: okHex(bgL + 0.075, tint * 1.4, hue),
    line: okHex(bgL + 0.16, tint * 2, hue),
    text: okHex(0.95 + contrastBoost / 2000, 0.012, hue),
    muted: okHex(0.74 + contrastBoost / 1000, 0.025, hue),
    accent: okHex(accentL, chroma, hue),
    accent2: okHex(0.76, chroma * 0.9, hue2),
    good: okHex(0.8, 0.15, 150),
    warn: okHex(0.84, 0.15, 85),
    bad: okHex(0.7, 0.18, 22),
  };
  let guard = 0;
  while (contrast(tokens.accent, tokens.bg) < 4.5 && guard < 20) { accentL += 0.02; tokens.accent = okHex(accentL, chroma, hue); guard += 1; }
  tokens.ink = contrast('#000000', tokens.accent) > contrast('#ffffff', tokens.accent) ? okHex(0.16, 0.03, hue) : '#ffffff';
  const pair = PAIRS[moods[0]] || [0, 3];
  const display = STACKS[pair[0]];
  const textFont = STACKS[pair[1]];
  const ratio = energy > 75 ? 1.5 : energy > 55 ? 1.333 : energy > 30 ? 1.25 : 1.2;
  const unit = density > 66 ? 4 : density > 33 ? 6 : 8;
  const radius = Math.round((corners / 100) * 28);
  const tex = texture || ['none', 'grain', 'dots', 'lines', 'mesh'][Math.floor(R() * 5)];
  const lay = layout || ['editorial', 'bento', 'stage', 'rail', 'stack'][Math.floor(R() * 5)];
  const dur = Math.round(520 - e * 300);
  const tilt = round((R() - 0.5) * (moods.includes('brutal') || moods.includes('playful') ? 4 : 1.2), 2);
  return {
    seed, moods, energy, density, corners, contrastBoost, harmony: harm, hue: Math.round(hue), hue2: Math.round(hue2),
    tokens, display: { name: display[0], stack: display[1] }, text: { name: textFont[0], stack: textFont[1] },
    ratio, unit, radius, texture: tex, layout: lay, dur, tilt,
    weight: moods.includes('luxe') || moods.includes('calm') ? 400 : moods.includes('bold') || moods.includes('brutal') ? 800 : 650,
    tracking: moods.includes('luxe') ? '0.02em' : moods.includes('bold') ? '-0.03em' : '-0.015em',
  };
}

export function fluid(minPx, maxPx, minW = 390, maxW = 3840) {
  const slope = (maxPx - minPx) / (maxW - minW);
  const yAt = minPx - slope * minW;
  return 'clamp(' + round(minPx / 16, 4) + 'rem, ' + round(yAt / 16, 4) + 'rem + ' + round(slope * 100, 4) + 'vw, ' + round(maxPx / 16, 4) + 'rem)';
}

export function typeScale(ratio, base = 16, steps = [-1, 0, 1, 2, 3, 4, 5]) {
  return steps.map((s) => ({ step: s, min: round(base * ratio ** s * (s > 2 ? 0.82 : 0.95), 2), max: round(base * 1.9 * ratio ** s, 2) }));
}

export const SPRING = 'linear(0, 0.0175, 0.0698 2.4%, 0.2826 5.8%, 0.5838 10%, 0.8457 14.6%, 1.0077 19.2%, 1.0897 23.6%, 1.1078 27.5%, 1.0928 31.8%, 1.0303 41.6%, 0.9946 51%, 0.9881 59.7%, 1.0011 79.5%, 1)';
export const EASES = { out: 'cubic-bezier(0.16, 1, 0.3, 1)', inout: 'cubic-bezier(0.65, 0, 0.35, 1)', spring: SPRING, snap: 'cubic-bezier(0.2, 0.9, 0.1, 1)' };

function textureCss(t, a) {
  if (t === 'grain') return "body::before{content:'';position:fixed;inset:-50%;pointer-events:none;z-index:0;opacity:.07;background-image:url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='160' height='160'%3E%3Cfilter id='n'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='.85' numOctaves='3' stitchTiles='stitch'/%3E%3C/filter%3E%3Crect width='100%25' height='100%25' filter='url(%23n)'/%3E%3C/svg%3E\");animation:art-grain 1.2s steps(6) infinite}\n@keyframes art-grain{to{transform:translate(4%,-3%)}}\n@media (prefers-reduced-motion:reduce){body::before{animation:none}}";
  if (t === 'dots') return 'body{background-image:radial-gradient(color-mix(in oklab,var(--c-line) 70%,transparent) 1px,transparent 1.4px);background-size:calc(var(--u)*5) calc(var(--u)*5)}';
  if (t === 'lines') return "body::after{content:'';position:fixed;inset:0;pointer-events:none;z-index:0;background:repeating-linear-gradient(0deg,rgba(255,255,255,.025) 0 1px,transparent 1px 3px)}";
  if (t === 'mesh') return 'body{background-image:radial-gradient(60vmax 40vmax at 12% 8%,color-mix(in oklab,var(--c-accent) 18%,transparent),transparent 70%),radial-gradient(50vmax 40vmax at 90% 30%,color-mix(in oklab,var(--c-accent-2) 14%,transparent),transparent 70%);background-attachment:fixed}';
  return '';
}

export function artCss(a, fontFaces = '') {
  const t = a.tokens;
  const sc = typeScale(a.ratio);
  const vars = [
    '--art-seed:"' + String(a.seed).slice(0, 24) + '"',
    '--c-bg:' + t.bg, '--c-surface:' + t.surface, '--c-raised:' + t.raised, '--c-line:' + t.line,
    '--c-text:' + t.text, '--c-muted:' + t.muted, '--c-accent:' + t.accent, '--c-accent-2:' + t.accent2, '--c-ink:' + t.ink,
    '--c-good:' + t.good, '--c-warn:' + t.warn, '--c-bad:' + t.bad,
    '--f-display:' + a.display.stack, '--f-text:' + a.text.stack, '--f-mono:ui-monospace,"Cascadia Code",Menlo,Consolas,monospace',
    '--w-display:' + a.weight, '--track-display:' + a.tracking,
    ...sc.map((s) => '--t' + (s.step < 0 ? 'm' + -s.step : s.step) + ':' + fluid(s.min, s.max)),
    '--u:' + a.unit + 'px', '--s1:calc(var(--u)*1)', '--s2:calc(var(--u)*2)', '--s3:calc(var(--u)*3)', '--s4:calc(var(--u)*5)', '--s5:calc(var(--u)*8)', '--s6:calc(var(--u)*13)',
    '--r:' + a.radius + 'px', '--r-s:' + Math.round(a.radius / 2) + 'px',
    '--ease:' + EASES.out, '--spring:' + SPRING, '--dur:' + a.dur + 'ms', '--tilt:' + a.tilt + 'deg',
    '--wrap:min(100% - var(--s4)*2, 120rem)',
  ];
  return [
    ':root{' + vars.join(';') + ';color-scheme:dark}',
    fontFaces,
    'html{background:var(--c-bg);color:var(--c-text);font-family:var(--f-text);font-size:var(--t0);line-height:1.55;-webkit-font-smoothing:antialiased;text-rendering:optimizeLegibility}',
    'body{margin:0;min-height:100dvh;background-color:var(--c-bg)}',
    'h1,h2,h3{font-family:var(--f-display);font-weight:var(--w-display);letter-spacing:var(--track-display);line-height:1.04;text-wrap:balance;margin:0}',
    'h1{font-size:var(--t5)}h2{font-size:var(--t3)}h3{font-size:var(--t2)}',
    'p{text-wrap:pretty;max-width:68ch}',
    '::selection{background:var(--c-accent);color:var(--c-ink)}',
    ':focus-visible{outline:2px solid var(--c-accent);outline-offset:3px;border-radius:var(--r-s)}',
    'button,.btn{min-height:44px;min-width:44px;padding:0 var(--s3);border-radius:var(--r);border:1px solid var(--c-accent);background:var(--c-accent);color:var(--c-ink);font:600 var(--t0)/1 var(--f-text);cursor:pointer;transition:transform var(--dur) var(--spring),background-color .2s,box-shadow .2s}',
    'button:hover,.btn:hover{box-shadow:0 0 0 4px color-mix(in oklab,var(--c-accent) 26%,transparent)}',
    'button:active,.btn:active{transform:scale(.97)}',
    'button:disabled,.btn:disabled{opacity:.5;cursor:not-allowed}',
    'button.quiet,.btn.quiet{background:transparent;color:var(--c-text);border-color:var(--c-muted)}',
    'input,select,textarea{min-height:44px;border-radius:var(--r-s);border:1px solid var(--c-line);background:var(--c-surface);color:var(--c-text);padding:0 var(--s2);font:inherit}',
    'input:focus,select:focus,textarea:focus{outline:none;border-color:var(--c-accent)}',
    textureCss(a.texture, a),
    '@media (prefers-reduced-motion:reduce){*,*::before,*::after{animation-duration:1ms!important;transition-duration:1ms!important;scroll-behavior:auto!important}}',
  ].filter(Boolean).join('\n');
}

export function replaceArtBlock(css, block) {
  const text = String(css || '');
  const start = text.indexOf(':root{--art-seed:');
  if (start < 0) return block + '\n\n' + text;
  const endMark = text.indexOf('@media (prefers-reduced-motion:reduce){*,*::before,*::after{', start);
  if (endMark < 0) return block + '\n\n' + text;
  const close = text.indexOf('}}', endMark);
  return text.slice(0, start) + block + text.slice(close + 2);
}

export const LAYOUT_KINDS = [
  ['stage', 'Stage', 'Full screen opening with layered depth'],
  ['bento', 'Bento', 'Mixed size tiles that reflow by container'],
  ['editorial', 'Editorial', 'Asymmetric columns with a wide lead'],
  ['split', 'Split', 'Two sides that stack on phones'],
  ['rail', 'Rail', 'Sticky side rail and a scrolling story'],
  ['grid', 'Auto grid', 'Cards that fill any width'],
  ['marquee', 'Marquee', 'An endless moving strip'],
  ['stats', 'Numbers', 'Big live values in a row'],
];

export function layoutCode(kind, { name = 'block', count = 6 } = {}) {
  const c = String(name).replace(/[^a-z0-9-]/gi, '').toLowerCase() || 'block';
  const items = (n, f) => Array.from({ length: n }, (_, i) => f(i)).join('\n');
  switch (kind) {
    case 'stage': return {
      html: '<section class="' + c + '">\n  <div class="' + c + '-back" aria-hidden="true"></div>\n  <div class="' + c + '-in">\n    <p class="' + c + '-kicker">Live on Kaspa</p>\n    <h1 class="' + c + '-title">Your headline</h1>\n    <p class="' + c + '-lead">One sentence that says what happens here.</p>\n    <div class="' + c + '-act"><button type="button">Start</button><button type="button" class="quiet">How it works</button></div>\n  </div>\n</section>',
      css: '.' + c + '{position:relative;min-height:100svh;display:grid;place-items:center;overflow:clip;isolation:isolate;padding:var(--s5) var(--s4)}\n.' + c + '-back{position:absolute;inset:-10%;z-index:-1;background:radial-gradient(40% 50% at 30% 30%,color-mix(in oklab,var(--c-accent) 40%,transparent),transparent 70%),radial-gradient(35% 45% at 75% 70%,color-mix(in oklab,var(--c-accent-2) 35%,transparent),transparent 70%);filter:blur(40px);transform:rotate(var(--tilt))}\n.' + c + '-in{display:grid;gap:var(--s3);max-width:min(100%,64rem);text-align:center;justify-items:center}\n.' + c + '-kicker{font:600 var(--tm1)/1 var(--f-mono);letter-spacing:.16em;text-transform:uppercase;color:var(--c-accent);margin:0}\n.' + c + '-title{font-size:var(--t5)}\n.' + c + '-lead{font-size:var(--t1);color:var(--c-muted);margin:0}\n.' + c + '-act{display:flex;gap:var(--s2);flex-wrap:wrap;justify-content:center}',
    };
    case 'bento': return {
      html: '<section class="' + c + '">\n' + items(Math.max(4, count), (i) => '  <article class="' + c + '-tile' + (i === 0 ? ' is-lead' : i === 3 ? ' is-tall' : '') + '">\n    <h3>Tile ' + (i + 1) + '</h3>\n    <p>Short line.</p>\n  </article>') + '\n</section>',
      css: '.' + c + '{container-type:inline-size;display:grid;gap:var(--s2);grid:auto-flow/repeat(auto-fill,minmax(min(100%,16rem),1fr));grid-auto-flow:dense;width:var(--wrap);margin-inline:auto}\n.' + c + '-tile{background:var(--c-surface);border:1px solid var(--c-line);border-radius:var(--r);padding:var(--s3);display:grid;align-content:end;min-height:12rem;gap:var(--s1);transition:transform var(--dur) var(--spring),border-color .2s}\n.' + c + '-tile:hover{transform:translateY(-3px);border-color:var(--c-accent)}\n.' + c + '-tile p{color:var(--c-muted);margin:0}\n@container (min-width:48rem){.' + c + '-tile.is-lead{grid-column:span 2;grid-row:span 2;min-height:25rem}.' + c + '-tile.is-tall{grid-row:span 2}}',
    };
    case 'editorial': return {
      html: '<section class="' + c + '">\n  <h2 class="' + c + '-lead">A wide opening line that sets the tone</h2>\n  <div class="' + c + '-body">\n    <p>First paragraph.</p>\n    <p>Second paragraph.</p>\n  </div>\n  <aside class="' + c + '-note">A side note or a live value.</aside>\n</section>',
      css: '.' + c + '{display:grid;gap:var(--s4);width:var(--wrap);margin-inline:auto;grid:auto-flow/repeat(12,minmax(0,1fr))}\n.' + c + '-lead{grid-column:1 / -1;font-size:var(--t4)}\n.' + c + '-body{grid-column:1 / -1;display:grid;gap:var(--s2);color:var(--c-muted)}\n.' + c + '-note{grid-column:1 / -1;border-left:2px solid var(--c-accent);padding-left:var(--s2);color:var(--c-text)}\n@media (min-width:60rem){.' + c + '-lead{grid-column:1 / span 9}.' + c + '-body{grid-column:3 / span 6}.' + c + '-note{grid-column:10 / span 3;align-self:start;position:sticky;top:var(--s4)}}',
    };
    case 'split': return {
      html: '<section class="' + c + '">\n  <div class="' + c + '-a"><h2>Left side</h2><p>What it is.</p></div>\n  <div class="' + c + '-b"><h2>Right side</h2><p>What you do.</p></div>\n</section>',
      css: '.' + c + '{display:flex;flex-wrap:wrap;gap:var(--s3);width:var(--wrap);margin-inline:auto}\n.' + c + '>*{flex:1 1 22rem;min-width:0;background:var(--c-surface);border:1px solid var(--c-line);border-radius:var(--r);padding:var(--s4);display:grid;gap:var(--s2)}\n.' + c + '-b{background:linear-gradient(160deg,color-mix(in oklab,var(--c-accent) 14%,var(--c-surface)),var(--c-surface))}',
    };
    case 'rail': return {
      html: '<section class="' + c + '">\n  <nav class="' + c + '-rail" aria-label="Sections">\n' + items(4, (i) => '    <a href="#' + c + '-' + (i + 1) + '">Part ' + (i + 1) + '</a>') + '\n  </nav>\n  <div class="' + c + '-story">\n' + items(4, (i) => '    <article id="' + c + '-' + (i + 1) + '"><h2>Part ' + (i + 1) + '</h2><p>Text.</p></article>') + '\n  </div>\n</section>',
      css: '.' + c + '{display:grid;gap:var(--s4);width:var(--wrap);margin-inline:auto}\n.' + c + '-rail{display:flex;gap:var(--s1);overflow-x:auto;position:sticky;top:0;padding:var(--s1) 0;background:var(--c-bg);z-index:2}\n.' + c + '-rail a{display:inline-flex;align-items:center;min-height:44px;padding:0 var(--s2);border-radius:var(--r-s);color:var(--c-muted);text-decoration:none;white-space:nowrap;border:1px solid var(--c-line)}\n.' + c + '-rail a:hover{color:var(--c-text);border-color:var(--c-accent)}\n.' + c + '-story{display:grid;gap:var(--s6)}\n.' + c + '-story article{scroll-margin-top:var(--s5);min-height:60svh}\n@media (min-width:60rem){.' + c + '{grid:auto-flow/14rem 1fr}.' + c + '-rail{flex-direction:column;align-self:start;top:var(--s4);overflow:visible}}',
    };
    case 'grid': return {
      html: '<section class="' + c + '">\n' + items(count, (i) => '  <article class="' + c + '-card"><h3>Card ' + (i + 1) + '</h3><p>Detail.</p></article>') + '\n</section>',
      css: '.' + c + '{display:grid;gap:var(--s2);grid:auto-flow/repeat(auto-fit,minmax(min(100%,18rem),1fr));width:var(--wrap);margin-inline:auto}\n.' + c + '-card{background:var(--c-surface);border:1px solid var(--c-line);border-radius:var(--r);padding:var(--s3);display:grid;gap:var(--s1)}\n.' + c + '-card p{color:var(--c-muted);margin:0}',
    };
    case 'marquee': return {
      html: '<div class="' + c + '" aria-label="Highlights">\n  <div class="' + c + '-track">\n' + items(6, (i) => '    <span>Item ' + (i + 1) + '</span>') + '\n' + items(6, (i) => '    <span aria-hidden="true">Item ' + (i + 1) + '</span>') + '\n  </div>\n</div>',
      css: '.' + c + '{overflow:clip;mask-image:linear-gradient(90deg,transparent,#000 10%,#000 90%,transparent);padding:var(--s2) 0}\n.' + c + '-track{display:flex;gap:var(--s4);width:max-content;animation:' + c + '-run 32s linear infinite}\n.' + c + '-track span{font:var(--w-display) var(--t2)/1 var(--f-display);color:var(--c-muted);white-space:nowrap}\n.' + c + ':hover .' + c + '-track{animation-play-state:paused}\n@keyframes ' + c + '-run{to{transform:translateX(-50%)}}\n@media (prefers-reduced-motion:reduce){.' + c + '-track{animation:none;flex-wrap:wrap;width:auto}}',
    };
    case 'stats': return {
      html: '<dl class="' + c + '">\n' + items(3, (i) => '  <div><dt>Value ' + (i + 1) + '</dt><dd data-live="v' + (i + 1) + '">0</dd></div>') + '\n</dl>',
      css: '.' + c + '{display:grid;grid:auto-flow/repeat(auto-fit,minmax(min(100%,12rem),1fr));gap:var(--s2);width:var(--wrap);margin:0 auto}\n.' + c + '>div{border-top:1px solid var(--c-line);padding-top:var(--s2)}\n.' + c + ' dt{font:600 var(--tm1)/1.2 var(--f-mono);letter-spacing:.12em;text-transform:uppercase;color:var(--c-muted)}\n.' + c + ' dd{margin:var(--s1) 0 0;font:var(--w-display) var(--t4)/1 var(--f-display);font-variant-numeric:tabular-nums;color:var(--c-text)}',
    };
    default: return { html: '', css: '' };
  }
}

export const MOTION_KINDS = [
  ['reveal', 'Reveal on scroll', 'Fades and lifts in as it enters the screen'],
  ['stagger', 'Stagger', 'Children arrive one after another'],
  ['parallax', 'Parallax', 'Layers move at their own speed while scrolling'],
  ['progress', 'Scroll progress', 'A bar that fills as the page is read'],
  ['tilt', 'Tilt on hover', 'Cards lean toward the pointer'],
  ['magnet', 'Magnetic', 'Buttons follow the pointer a little'],
  ['count', 'Count up', 'Numbers roll to their value'],
  ['pages', 'Page transitions', 'Smooth cross fades between pages'],
];

export function motionCode(kind, { name = 'm', dur = 700, ease = 'out', distance = 24 } = {}) {
  const c = String(name).replace(/[^a-z0-9-]/gi, '').toLowerCase() || 'm';
  const e = EASES[ease] || EASES.out;
  switch (kind) {
    case 'reveal': return {
      css: '.' + c + '{opacity:1}\n@supports (animation-timeline:view()){.' + c + '{animation:' + c + '-in linear both;animation-timeline:view();animation-range:entry 5% cover 30%}}\n@keyframes ' + c + '-in{from{opacity:0;transform:translateY(' + distance + 'px) scale(.98);filter:blur(6px)}to{opacity:1;transform:none;filter:none}}\n@media (prefers-reduced-motion:reduce){.' + c + '{animation:none}}',
      js: '',
      use: 'Add class="' + c + '" to any element.',
    };
    case 'stagger': return {
      css: '.' + c + '>*{opacity:0;transform:translateY(' + distance + 'px);transition:opacity ' + dur + 'ms ' + e + ',transform ' + dur + 'ms ' + e + ';transition-delay:calc(var(--i,0)*70ms)}\n.' + c + '.is-in>*{opacity:1;transform:none}\n@media (prefers-reduced-motion:reduce){.' + c + '>*{opacity:1;transform:none;transition:none}}',
      js: "document.querySelectorAll('." + c + "').forEach((g)=>{[...g.children].forEach((k,i)=>k.style.setProperty('--i',i));new IntersectionObserver((es,o)=>{es.forEach((x)=>{if(x.isIntersecting){g.classList.add('is-in');o.disconnect();}});},{threshold:.15}).observe(g);});",
      use: 'Add class="' + c + '" to a list or grid.',
    };
    case 'parallax': return {
      css: '@supports (animation-timeline:scroll()){.' + c + '{animation:' + c + '-move linear both;animation-timeline:scroll(root);will-change:transform}}\n@keyframes ' + c + '-move{to{transform:translateY(calc(var(--speed,0.3)*-40vh))}}\n@media (prefers-reduced-motion:reduce){.' + c + '{animation:none}}',
      js: '',
      use: 'Add class="' + c + '" and style="--speed:0.5" to a layer.',
    };
    case 'progress': return {
      css: '.' + c + '{position:fixed;inset:0 0 auto;height:3px;background:var(--c-accent,#49eacb);transform-origin:0 50%;transform:scaleX(0);z-index:50}\n@supports (animation-timeline:scroll()){.' + c + '{animation:' + c + '-grow linear both;animation-timeline:scroll(root)}}\n@keyframes ' + c + '-grow{to{transform:scaleX(1)}}',
      js: '',
      use: 'Add <div class="' + c + '" aria-hidden="true"></div> at the top of the body.',
    };
    case 'tilt': return {
      css: '.' + c + '{transform:perspective(900px) rotateX(var(--rx,0deg)) rotateY(var(--ry,0deg));transition:transform ' + dur + 'ms ' + e + ';transform-style:preserve-3d}',
      js: "if(matchMedia('(hover:hover) and (prefers-reduced-motion:no-preference)').matches){document.querySelectorAll('." + c + "').forEach((el)=>{el.addEventListener('pointermove',(ev)=>{const r=el.getBoundingClientRect();el.style.setProperty('--ry',((ev.clientX-r.left)/r.width-.5)*10+'deg');el.style.setProperty('--rx',-((ev.clientY-r.top)/r.height-.5)*10+'deg');});el.addEventListener('pointerleave',()=>{el.style.setProperty('--rx','0deg');el.style.setProperty('--ry','0deg');});});}",
      use: 'Add class="' + c + '" to a card.',
    };
    case 'magnet': return {
      css: '.' + c + '{transition:transform ' + dur + 'ms ' + EASES.spring + '}',
      js: "if(matchMedia('(hover:hover) and (prefers-reduced-motion:no-preference)').matches){document.querySelectorAll('." + c + "').forEach((el)=>{el.addEventListener('pointermove',(ev)=>{const r=el.getBoundingClientRect();el.style.transform='translate('+((ev.clientX-r.left-r.width/2)*.25)+'px,'+((ev.clientY-r.top-r.height/2)*.3)+'px)';});el.addEventListener('pointerleave',()=>{el.style.transform='';});});}",
      use: 'Add class="' + c + '" to a button.',
    };
    case 'count': return {
      css: '.' + c + '{font-variant-numeric:tabular-nums}',
      js: "window.countTo=(el,to,ms=" + dur * 2 + ")=>{const from=Number(el.dataset.v||0);const t0=performance.now();const reduce=matchMedia('(prefers-reduced-motion:reduce)').matches;const step=(t)=>{const k=reduce?1:Math.min(1,(t-t0)/ms);const v=from+(to-from)*(1-Math.pow(1-k,4));el.textContent=Math.round(v).toLocaleString();if(k<1)requestAnimationFrame(step);else el.dataset.v=to;};requestAnimationFrame(step);};",
      use: 'Call countTo(element, 1234) when a value arrives.',
    };
    case 'pages': return {
      css: '@view-transition{navigation:auto}\n::view-transition-old(root),::view-transition-new(root){animation-duration:' + dur + 'ms;animation-timing-function:' + e + '}\n@media (prefers-reduced-motion:reduce){::view-transition-group(*){animation:none}}',
      js: '',
      use: 'Pages of your event cross fade as they change.',
    };
    default: return { css: '', js: '', use: '' };
  }
}

export const SCENES = [
  ['flow', 'Flow field', 'Warped noise that drifts like ink'],
  ['aurora', 'Aurora', 'Soft bands of light'],
  ['grid', 'Horizon grid', 'A glowing floor that runs to the horizon'],
  ['orbs', 'Liquid orbs', 'Blobs that merge and part'],
  ['stars', 'Star field', 'Depth with drifting points'],
  ['silk', 'Silk', 'Interference waves like fabric'],
];

const NOISE = 'float h(vec2 p){return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453);}float n(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);return mix(mix(h(i),h(i+vec2(1,0)),f.x),mix(h(i+vec2(0,1)),h(i+vec2(1,1)),f.x),f.y);}float fbm(vec2 p){float v=0.,a=.5;for(int i=0;i<5;i++){v+=a*n(p);p=p*2.03+vec2(1.7,9.2);a*=.5;}return v;}';

export function sceneShader(kind) {
  const head = 'precision highp float;uniform vec2 R;uniform float T;uniform vec3 A;uniform vec3 B;uniform vec3 C;uniform float S;uniform float G;' + NOISE;
  const tail = 'col+=(h(gl_FragCoord.xy+T)-.5)*G*.08;gl_FragColor=vec4(col,1.);}';
  const uv = 'void main(){vec2 uv=gl_FragCoord.xy/R;vec2 p=(gl_FragCoord.xy-.5*R)/min(R.x,R.y)*S;float t=T;';
  switch (kind) {
    case 'aurora': return head + uv + 'float b=0.;for(int i=0;i<3;i++){float fi=float(i);float y=uv.y-.55-.12*sin(p.x*1.3+t*.25+fi*2.1)-.08*fbm(vec2(p.x*1.5+t*.1,fi));b+=.014/abs(y+.07*fi)*smoothstep(1.,.2,uv.y);}vec3 col=C*.9+mix(A,B,uv.x)*b*.35;' + tail;
    case 'grid': return head + uv + 'vec2 q=vec2(p.x,p.y+.35);float z=.4/max(.02,-q.y);vec2 g=vec2(q.x*z,z+t*.6);vec2 f=abs(fract(g)-.5);float l=smoothstep(.06,0.,min(f.x,f.y)*z*.12);float fade=smoothstep(0.,-.6,q.y)*step(q.y,0.);float sun=smoothstep(.32,.3,length(p-vec2(0.,.18)))*step(.0,p.y-.02+.03*step(.5,fract(p.y*14.)));vec3 col=C+A*l*fade+mix(B,A,p.y*2.)*sun+B*.25*smoothstep(.6,0.,abs(q.y));' + tail;
    case 'orbs': return head + uv + 'float f=0.;for(int i=0;i<6;i++){float fi=float(i);vec2 c=.55*vec2(sin(t*.3+fi*1.7),cos(t*.23+fi*2.3));f+=.06/dot(p-c,p-c+.02);}float m=smoothstep(.9,1.4,f);vec3 col=mix(C,mix(A,B,uv.y),m)+A*.15*smoothstep(.4,1.,f);' + tail;
    case 'stars': return head + uv + 'vec3 col=C;for(int l=0;l<3;l++){float fl=float(l)+1.;vec2 q=p*(8.*fl)+vec2(t*.05*fl,t*.02*fl);vec2 i=floor(q);vec2 f=fract(q)-.5;float r=h(i+fl);vec2 o=vec2(h(i+3.1),h(i+7.7))-.5;float d=length(f-o*.7);col+=mix(A,B,r)*smoothstep(.05*r,.0,d)*step(.82,r)*(1.4-fl*.3);}col+=A*.06*fbm(p+t*.02);' + tail;
    case 'silk': return head + uv + 'float v=sin(p.x*3.+sin(p.y*2.+t*.4)*1.5)+sin(p.y*4.+sin(p.x*3.-t*.3))*.8;v+=fbm(p*1.5+t*.05)*1.2;float k=.5+.5*sin(v*2.2);vec3 col=mix(C,mix(A,B,k),.35+.4*smoothstep(.2,1.,k));' + tail;
    default: return head + uv + 'vec2 q=vec2(fbm(p+t*.05),fbm(p+vec2(5.2,1.3)-t*.04));vec2 r=vec2(fbm(p+3.*q+vec2(1.7,9.2)+t*.03),fbm(p+3.*q+vec2(8.3,2.8)));float f=fbm(p+3.*r);vec3 col=mix(C,A,clamp(f*f*2.,0.,1.));col=mix(col,B,clamp(length(q)*.6,0.,1.)*.6);col*=.55+.6*f;' + tail;
  }
}

function v3(h) { return '[' + hexRgb(h).map((x) => round(x, 3)).join(',') + ']'; }

export function sceneJs({ kind = 'flow', a = '#49eacb', b = '#7a5cff', c = '#05070b', speed = 0.6, scale = 2, grain = 0.5 }) {
  const frag = sceneShader(kind).replace(/'/g, "\\'");
  return "(()=>{const run=(cv)=>{const gl=cv.getContext('webgl',{antialias:false,alpha:false,powerPreference:'low-power'});if(!gl)return;const v='attribute vec2 p;void main(){gl_Position=vec4(p,0.,1.);}';const f='" + frag + "';const sh=(t,s)=>{const o=gl.createShader(t);gl.shaderSource(o,s);gl.compileShader(o);return o;};const pr=gl.createProgram();gl.attachShader(pr,sh(gl.VERTEX_SHADER,v));gl.attachShader(pr,sh(gl.FRAGMENT_SHADER,f));gl.linkProgram(pr);if(!gl.getProgramParameter(pr,gl.LINK_STATUS))return;gl.useProgram(pr);const bf=gl.createBuffer();gl.bindBuffer(gl.ARRAY_BUFFER,bf);gl.bufferData(gl.ARRAY_BUFFER,new Float32Array([-1,-1,3,-1,-1,3]),gl.STATIC_DRAW);const at=gl.getAttribLocation(pr,'p');gl.enableVertexAttribArray(at);gl.vertexAttribPointer(at,2,gl.FLOAT,false,0,0);const u=(n)=>gl.getUniformLocation(pr,n);const d=cv.dataset;const col=(k,x)=>{const m=/^#?([0-9a-f]{6})$/i.exec(d[k]||'');if(!m)return x;const n=parseInt(m[1],16);return[(n>>16)/255,((n>>8)&255)/255,(n&255)/255];};gl.uniform3fv(u('A'),col('a'," + v3(a) + "));gl.uniform3fv(u('B'),col('b'," + v3(b) + "));gl.uniform3fv(u('C'),col('c'," + v3(c) + "));gl.uniform1f(u('S'),Number(d.scale||" + scale + "));gl.uniform1f(u('G'),Number(d.grain||" + grain + "));const sp=Number(d.speed||" + speed + ");const reduce=matchMedia('(prefers-reduced-motion:reduce)').matches;let w=0,h=0,on=true,t0=performance.now(),raf=0;const size=()=>{const k=Math.min(window.devicePixelRatio||1,1.5)*.75;const r=cv.getBoundingClientRect();const nw=Math.max(1,Math.round(r.width*k)),nh=Math.max(1,Math.round(r.height*k));if(nw!==w||nh!==h){w=nw;h=nh;cv.width=w;cv.height=h;gl.viewport(0,0,w,h);gl.uniform2f(u('R'),w,h);}};const frame=(t)=>{size();gl.uniform1f(u('T'),reduce?8.:(t-t0)/1000*sp);gl.drawArrays(gl.TRIANGLES,0,3);if(on&&!reduce)raf=requestAnimationFrame(frame);};new ResizeObserver(()=>{if(reduce||!on)frame(performance.now());}).observe(cv);new IntersectionObserver((es)=>{on=es[0].isIntersecting&&!document.hidden;cancelAnimationFrame(raf);if(on)raf=requestAnimationFrame(frame);}).observe(cv);document.addEventListener('visibilitychange',()=>{on=!document.hidden;cancelAnimationFrame(raf);if(on)raf=requestAnimationFrame(frame);});raf=requestAnimationFrame(frame);};document.querySelectorAll('canvas[data-scene]').forEach(run);})();";
}

export const SCENE_CSS = 'canvas[data-scene]{position:fixed;inset:0;width:100%;height:100%;z-index:-1;display:block;pointer-events:none}';

export const SOUNDS = [
  ['tap', 'Tap', { wave: 'sine', freq: 660, to: 520, decay: 0.07, noise: 0, gain: 0.25 }],
  ['confirm', 'Confirm', { wave: 'triangle', freq: 523, to: 1046, decay: 0.22, noise: 0, gain: 0.25 }],
  ['error', 'Error', { wave: 'square', freq: 220, to: 140, decay: 0.25, noise: 0, gain: 0.12 }],
  ['reveal', 'Reveal', { wave: 'sine', freq: 300, to: 900, decay: 0.45, noise: 0.15, gain: 0.2 }],
  ['tick', 'Tick', { wave: 'square', freq: 1800, to: 1800, decay: 0.02, noise: 0, gain: 0.08 }],
  ['whoosh', 'Whoosh', { wave: 'sine', freq: 120, to: 60, decay: 0.5, noise: 0.8, gain: 0.25 }],
  ['win', 'Win', { wave: 'triangle', freq: 392, to: 1568, decay: 0.6, noise: 0, gain: 0.25 }],
];

export function playSound(ctx, s) {
  const t = ctx.currentTime;
  const g = ctx.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(Math.max(0.0002, s.gain), t + 0.008);
  g.gain.exponentialRampToValueAtTime(0.0001, t + s.decay);
  g.connect(ctx.destination);
  const o = ctx.createOscillator();
  o.type = s.wave;
  o.frequency.setValueAtTime(s.freq, t);
  o.frequency.exponentialRampToValueAtTime(Math.max(20, s.to), t + s.decay);
  o.connect(g); o.start(t); o.stop(t + s.decay + 0.02);
  if (s.noise > 0) {
    const len = Math.ceil(ctx.sampleRate * s.decay);
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < len; i += 1) d[i] = (Math.random() * 2 - 1) * (1 - i / len);
    const src = ctx.createBufferSource(); src.buffer = buf;
    const f = ctx.createBiquadFilter(); f.type = 'bandpass'; f.frequency.setValueAtTime(s.freq * 4, t); f.frequency.exponentialRampToValueAtTime(Math.max(40, s.to * 4), t + s.decay);
    const ng = ctx.createGain(); ng.gain.value = s.noise * s.gain;
    src.connect(f); f.connect(ng); ng.connect(g); src.start(t);
  }
}

export function soundJs(set) {
  const data = JSON.stringify(Object.fromEntries(set.map(([k, , s]) => [k, s])));
  return "(()=>{const S=" + data + ";let ctx=null,muted=false;try{muted=localStorage.getItem('ui-sound-muted')==='1';}catch(e){}const play=(name)=>{const s=S[name];if(!s||muted)return;if(!ctx){const A=window.AudioContext||window.webkitAudioContext;if(!A)return;ctx=new A();}if(ctx.state==='suspended')ctx.resume();const t=ctx.currentTime;const g=ctx.createGain();g.gain.setValueAtTime(.0001,t);g.gain.exponentialRampToValueAtTime(Math.max(.0002,s.gain),t+.008);g.gain.exponentialRampToValueAtTime(.0001,t+s.decay);g.connect(ctx.destination);const o=ctx.createOscillator();o.type=s.wave;o.frequency.setValueAtTime(s.freq,t);o.frequency.exponentialRampToValueAtTime(Math.max(20,s.to),t+s.decay);o.connect(g);o.start(t);o.stop(t+s.decay+.02);if(s.noise>0){const n=Math.ceil(ctx.sampleRate*s.decay);const b=ctx.createBuffer(1,n,ctx.sampleRate);const d=b.getChannelData(0);for(let i=0;i<n;i++)d[i]=(Math.random()*2-1)*(1-i/n);const src=ctx.createBufferSource();src.buffer=b;const f=ctx.createBiquadFilter();f.type='bandpass';f.frequency.value=s.freq*4;const ng=ctx.createGain();ng.gain.value=s.noise*s.gain;src.connect(f);f.connect(ng);ng.connect(g);src.start(t);}};window.uiSound={play,mute:(m)=>{muted=!!m;try{localStorage.setItem('ui-sound-muted',muted?'1':'0');}catch(e){}},muted:()=>muted};document.addEventListener('click',(e)=>{const el=e.target.closest('[data-sound]');if(el)play(el.dataset.sound);});})();";
}

export function addToHtml(html, tag, where = 'body') {
  const h = String(html || '');
  if (h.includes(tag)) return h;
  if (where === 'head' && /<\/head>/i.test(h)) return h.replace(/<\/head>/i, '  ' + tag + '\n</head>');
  if (/<\/body>/i.test(h)) return h.replace(/<\/body>/i, '  ' + tag + '\n</body>');
  return h + '\n' + tag + '\n';
}

export function addDesignBlock({ code, files, activePath, onInsert, onWrite, onAppend }) {
  let inserted = true;
  if (/\.html$/i.test(activePath || '')) {
    // A clipboard fallback leaves the document unchanged. Do not write a
    // dependent stylesheet or report that the block was inserted.
    if (onInsert(code.html) !== true) return false;
  } else {
    const current = files['index.html']?.text || '';
    const next = addToHtml(current, code.html.replace(/\n/g, '\n  '));
    inserted = next !== current;
    if (inserted) onWrite('index.html', next);
  }
  onAppend('style.css', code.css);
  return inserted;
}

export function addAfterBodyOpen(html, tag) {
  const h = String(html || '');
  if (h.includes(tag)) return h;
  const m = /<body[^>]*>/i.exec(h);
  if (!m) return tag + '\n' + h;
  return h.slice(0, m.index + m[0].length) + '\n  ' + tag + h.slice(m.index + m[0].length);
}

export function cssColorsIn(css) {
  const out = new Set();
  for (const m of String(css || '').matchAll(/#[0-9a-f]{6}\b/gi)) out.add(m[0].toLowerCase());
  return [...out].slice(0, 40);
}

export function auditCss(css) {
  const out = [];
  const text = String(css || '');
  const rules = text.split('}').map((r) => r.split('{')).filter((x) => x.length === 2);
  for (const [sel, body] of rules) {
    const fg = /(?:^|;)\s*color\s*:\s*(#[0-9a-f]{6})/i.exec(body)?.[1];
    const bg = /background(?:-color)?\s*:\s*(#[0-9a-f]{6})/i.exec(body)?.[1];
    if (fg && bg) { const r = contrast(fg, bg); if (r < 4.5) out.push({ level: r < 3 ? 'error' : 'warn', text: sel.trim().slice(0, 60) + ': text ' + fg + ' on ' + bg + ' is ' + r.toFixed(2) + ' to 1. Aim for 4.5.' }); }
    const fs = /font-size\s*:\s*(\d+(?:\.\d+)?)px/i.exec(body)?.[1];
    if (fs && Number(fs) < 12) out.push({ level: 'warn', text: sel.trim().slice(0, 60) + ': ' + fs + 'px text is hard to read on phones.' });
    const mh = /(?:^|;)\s*height\s*:\s*(\d+)px/i.exec(body)?.[1];
    if (/button|\.btn|\[role=.?button/i.test(sel) && mh && Number(mh) < 44) out.push({ level: 'warn', text: sel.trim().slice(0, 60) + ': buttons should be at least 44px tall to tap.' });
  }
  if (/outline\s*:\s*(none|0)/i.test(text) && !/:focus-visible/.test(text)) out.push({ level: 'error', text: 'Focus outlines are turned off and no :focus-visible style replaces them.' });
  if (/animation|transition/i.test(text) && !/prefers-reduced-motion/.test(text)) out.push({ level: 'warn', text: 'There is motion but no prefers-reduced-motion rule.' });
  return out;
}
