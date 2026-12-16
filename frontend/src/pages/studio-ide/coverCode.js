// coverCode.js. A cover written as code: cover.svg in the site files, 1600 by 1000, the shape of every Explore card.
// Shapes, gradients, filters, text, your fonts and images, and HTML and CSS inside <foreignObject>.
// Files it points at (assets/...) are put inside it, so it draws the same everywhere.
export const COVER_W = 1600;
export const COVER_H = 1000;
export const COVER_FILE = 'cover.svg';
export const BLANK_COVER = `<svg xmlns="http://www.w3.org/2000/svg" width="${COVER_W}" height="${COVER_H}" viewBox="0 0 ${COVER_W} ${COVER_H}">\n\n</svg>\n`;

const MIME = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', svg: 'image/svg+xml', woff2: 'font/woff2', mp3: 'audio/mpeg', ogg: 'audio/ogg', wav: 'audio/wav', css: 'text/css', txt: 'text/plain', json: 'application/json' };

export function b64(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return typeof btoa === 'function' ? btoa(s) : Buffer.from(s, 'binary').toString('base64');
}

function fileBytes(f) {
  if (!f) return null;
  if (f.bytes) return f.bytes instanceof Uint8Array ? f.bytes : new Uint8Array(f.bytes);
  return new TextEncoder().encode(f.text ?? '');
}

/** The cover SVG ready to draw: root sized 1600 by 1000 and every local file inlined. */
export function coverSvg(text, files = {}) {
  const src = String(text || '');
  const m = src.match(/<svg\b[^>]*>/i);
  if (!m) return { svg: '', problems: ['cover.svg needs an <svg> root element.'], missing: [] };
  let root = m[0];
  if (!/\sxmlns=/.test(root)) root = root.replace(/<svg\b/i, '<svg xmlns="http://www.w3.org/2000/svg"');
  root = root.replace(/\swidth="[^"]*"/i, '').replace(/\sheight="[^"]*"/i, '').replace(/<svg\b/i, `<svg width="${COVER_W}" height="${COVER_H}"`);
  if (!/\sviewBox=/i.test(root)) root = root.replace(/<svg\b/i, `<svg viewBox="0 0 ${COVER_W} ${COVER_H}"`);
  let svg = src.slice(0, m.index) + root + src.slice(m.index + m[0].length);
  if (!/xmlns:xlink=/.test(root) && /xlink:href/.test(svg)) svg = svg.replace(/<svg\b/i, '<svg xmlns:xlink="http://www.w3.org/1999/xlink"');
  const missing = new Set();
  const external = new Set();
  const swap = (ref) => {
    const r = String(ref).trim();
    if (!r || /^(data:|#)/i.test(r)) return null;
    if (/^(https?:)?\/\//i.test(r)) { external.add(r); return null; }
    const path = r.replace(/^\.?\//, '').split(/[?#]/)[0];
    const f = files[path];
    if (!f) { missing.add(path); return null; }
    const ext = path.split('.').pop().toLowerCase();
    return `data:${MIME[ext] || 'application/octet-stream'};base64,${b64(fileBytes(f))}`;
  };
  svg = svg.replace(/((?:xlink:)?href|src)\s*=\s*(["'])([^"']*)\2/gi, (all, attr, q, ref) => { const d = swap(ref); return d ? `${attr}=${q}${d}${q}` : all; });
  svg = svg.replace(/url\(\s*(["']?)([^"')]+)\1\s*\)/gi, (all, q, ref) => { const d = swap(ref); return d ? `url("${d}")` : all; });
  const problems = [];
  if (external.size) problems.push(`A cover draws only its own files. Not drawn: ${[...external].slice(0, 3).join(', ')}.`);
  if (missing.size) problems.push(`Not in your files: ${[...missing].slice(0, 4).join(', ')}.`);
  return { svg, problems, missing: [...missing] };
}
