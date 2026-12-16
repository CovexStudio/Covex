// ideCanvasExport.js. Export a Canvas board as a sharp PNG (at 1x to 4x) or as a self contained SVG.
// Pictures and the creator's own fonts are embedded, so the file looks the same anywhere.
import { canvasSvg } from './ideCanvas.js';

const MIME = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', svg: 'image/svg+xml', woff2: 'font/woff2', woff: 'font/woff', ttf: 'font/ttf', otf: 'font/otf' };
export const mimeOf = (p) => MIME[String(p).split('.').pop().toLowerCase()] || 'application/octet-stream';
export function b64(bytes) {
  const u = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let s = ''; for (let k = 0; k < u.length; k += 0x8000) s += String.fromCharCode.apply(null, u.subarray(k, k + 0x8000));
  return btoa(s);
}
const bytesOf = (f) => (f?.bytes ? new Uint8Array(f.bytes) : new TextEncoder().encode(f?.text ?? ''));
export const dataUrl = (path, f) => 'data:' + mimeOf(path) + ';base64,' + b64(bytesOf(f));

/** A self contained SVG of the board: pictures and used fonts are embedded. */
export function exportSvg(board, files, fontFiles = [], still = false) {
  const href = (p) => (files?.[p] ? dataUrl(p, files[p]) : p);
  const used = fontFiles.filter((f) => board.items.some((i) => i.type === 'text' && String(i.font).includes('"' + f.family + '"')));
  const fontCss = used.map((f) => '@font-face { font-family: "' + f.family.replace(/["\\]/g, '') + '"; src: url("' + href(f.path) + '"); }').join('\n') + (used.length ? '\n' : '');
  return canvasSvg(board, { href, fontCss, still });
}
/** Renders an SVG text to PNG bytes at a whole number scale. */
export async function svgToPng(svg, w, h, scale = 2) {
  const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
  try {
    const im = new Image(); im.decoding = 'sync'; im.src = url;
    await im.decode();
    const c = document.createElement('canvas'); c.width = Math.round(w * scale); c.height = Math.round(h * scale);
    const x = c.getContext('2d'); x.imageSmoothingQuality = 'high';
    x.drawImage(im, 0, 0, c.width, c.height);
    const blob = await new Promise((r) => c.toBlob(r, 'image/png'));
    return new Uint8Array(await blob.arrayBuffer());
  } finally { URL.revokeObjectURL(url); }
}
export function download(name, bytes, mime) {
  const url = URL.createObjectURL(new Blob([bytes], { type: mime }));
  const a = document.createElement('a'); a.href = url; a.download = name; a.rel = 'noopener';
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}
