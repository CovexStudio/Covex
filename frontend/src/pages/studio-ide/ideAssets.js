// ideAssets.js (design stream). Helpers for the Assets manager: kinds, snippets, crop maths
// and file names. The canvas work lives in IdeAssets.jsx.

export const MIME = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', svg: 'image/svg+xml', avif: 'image/avif', mp4: 'video/mp4', webm: 'video/webm', mp3: 'audio/mpeg', ogg: 'audio/ogg', wav: 'audio/wav', woff2: 'font/woff2', woff: 'font/woff', ttf: 'font/ttf', otf: 'font/otf' };
export const extOf = (p) => String(p).split('.').pop().toLowerCase();
export const mimeOf = (p) => MIME[extOf(p)] || 'application/octet-stream';

export function kindOf(p) {
  const e = extOf(p);
  if (['png', 'jpg', 'jpeg', 'webp', 'gif', 'svg', 'avif'].includes(e)) return 'Images';
  if (['mp4', 'webm'].includes(e)) return 'Video';
  if (['mp3', 'ogg', 'wav'].includes(e)) return 'Sound';
  if (['woff2', 'woff', 'ttf', 'otf'].includes(e)) return 'Fonts';
  return '';
}
export const ASSET_KINDS = ['Images', 'Video', 'Sound', 'Fonts'];

/** Media files of a site (svg counts as an image even though it is text). */
export function assetList(files) {
  return Object.keys(files || {}).filter((p) => kindOf(p)).sort((a, b) => a.localeCompare(b));
}

const base = (p) => p.split('/').pop().replace(/\.[^.]+$/, '');
const human = (p) => base(p).replace(/[-_]+/g, ' ').trim();

/** A path that is not taken yet: assets/name-2.webp and so on. */
export function freePath(files, wanted) {
  if (!files[wanted]) return wanted;
  const dot = wanted.lastIndexOf('.');
  const stem = dot > 0 ? wanted.slice(0, dot) : wanted;
  const ext = dot > 0 ? wanted.slice(dot) : '';
  for (let i = 2; i < 1000; i += 1) if (!files[`${stem}-${i}${ext}`]) return `${stem}-${i}${ext}`;
  return `${stem}-${Date.now()}${ext}`;
}

/** Path of a derived file next to the original with a new ending. */
export function derivedPath(files, p, suffix, ext) {
  const dir = p.includes('/') ? p.slice(0, p.lastIndexOf('/') + 1) : 'assets/';
  return freePath(files, `${dir}${base(p)}${suffix}.${ext}`);
}

/** Code to use an asset: HTML for the page or CSS for a style sheet. */
export function snippetFor(p, mode = 'html', info = {}) {
  const k = kindOf(p);
  const w = info.width ? ` width="${info.width}"` : '';
  const h = info.height ? ` height="${info.height}"` : '';
  if (mode === 'css') {
    if (k === 'Fonts') {
      const fam = human(p).replace(/\b\w/g, (c) => c.toUpperCase());
      const fmt = { woff2: 'woff2', woff: 'woff', ttf: 'truetype', otf: 'opentype' }[extOf(p)];
      return `@font-face {\n  font-family: "${fam}";\n  src: url("${p}") format("${fmt}");\n  font-display: swap;\n}\n`;
    }
    return `url("${p}")`;
  }
  if (k === 'Images') return `<img src="${p}" alt="${human(p)}"${w}${h} loading="lazy">`;
  if (k === 'Video') return `<video src="${p}"${info.poster ? ` poster="${info.poster}"` : ''}${w}${h} autoplay muted loop playsinline></video>`;
  if (k === 'Sound') return `<audio src="${p}" controls preload="none"></audio>`;
  if (k === 'Fonts') return snippetFor(p, 'css');
  return p;
}

/** A crop rectangle inside an image, kept inside its bounds, with an optional width:height ratio. */
export function clampCrop(r, W, H, ratio = 0) {
  let { x, y, w, h } = { x: Math.round(r.x || 0), y: Math.round(r.y || 0), w: Math.round(r.w || W), h: Math.round(r.h || H) };
  w = Math.max(1, Math.min(W, w)); h = Math.max(1, Math.min(H, h));
  if (ratio > 0) {
    if (w / h > ratio) w = Math.max(1, Math.round(h * ratio)); else h = Math.max(1, Math.round(w / ratio));
    if (w > W) { w = W; h = Math.round(W / ratio); }
    if (h > H) { h = H; w = Math.round(H * ratio); }
  }
  x = Math.max(0, Math.min(W - w, x)); y = Math.max(0, Math.min(H - h, y));
  return { x, y, w, h };
}

/** Output size for a crop scaled down to fit maxW (never scaled up). */
export function fitSize(w, h, maxW) {
  if (!Number.isFinite(maxW) || maxW <= 0 || w <= maxW) return { w, h };
  const width = Math.max(1, Math.round(maxW));
  return { w: width, h: Math.max(1, Math.round((h * width) / w)) };
}

/** "16:9" -> 1.777..., "Free" -> 0. */
export function ratioOf(s) {
  const m = String(s).match(/^(\d+):(\d+)$/);
  return m ? Number(m[1]) / Number(m[2]) : 0;
}

/** Time as m:ss.t for the video scrubber. */
export function clock(t) {
  const tenths = Number.isFinite(t) ? Math.max(0, Math.round(t * 10)) : 0;
  const seconds = Math.floor(tenths / 10) % 60;
  return `${Math.floor(tenths / 600)}:${String(seconds).padStart(2, '0')}.${tenths % 10}`;
}

// Each mounted preview owns only the face it added. A late load cannot put
// an old project's font back into the document after a switch.
export function loadPreviewFont(name, bytes, onReady) {
  let active = true;
  let installed;
  const fonts = globalThis.document?.fonts;
  Promise.resolve().then(async () => {
    if (!active) return;
    try {
      const face = await new FontFace(name, bytes).load();
      if (!active) return;
      fonts.add(face);
      installed = face;
    } catch {
      if (active) onReady?.(false);
      return;
    }
    onReady?.(true);
  });
  return () => {
    active = false;
    if (installed) fonts.delete(installed);
  };
}
