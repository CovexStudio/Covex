// bundle.js (creator platform). A creator site as files: read, check and digest exactly the way
// the server does (platform.rs manifest_digest and review_bundle), so problems show before signing.
import { sha256Hex } from './codec.js';

// Runtime stream (gap audit 2026-12-10, G4). Same numbers as platform.rs: text and code files up to
// 4 MB, media, fonts, models, WebAssembly and binary data up to 12 MB, video up to 24 MB, 40 MB and
// 1000 files a site.
export const LIMITS = Object.freeze({ total: 500_000_000, file: 16 * 1024 * 1024, media: 100 * 1024 * 1024, video: 250 * 1024 * 1024, files: 1000 });
const TEXT_TYPES = ['html', 'css', 'js', 'mjs', 'json', 'svg', 'txt', 'gltf', 'csv', 'glsl', 'vert', 'frag', 'wgsl', 'xml', 'md', 'tsv', 'map', 'webmanifest'];
const MEDIA_TYPES = ['png', 'jpg', 'jpeg', 'webp', 'gif', 'avif', 'ico', 'ktx2', 'hdr', 'woff', 'woff2', 'ttf', 'otf', 'mp3', 'ogg', 'oga', 'opus', 'wav', 'm4a', 'aac', 'flac', 'wasm', 'glb', 'bin', 'data'];
const TYPES = [...TEXT_TYPES, ...MEDIA_TYPES, 'mp4', 'webm'];
export const SITE_FILE_TYPES = Object.freeze([...TYPES]);
const ext = (p) => String(p).split('.').pop().toLowerCase();
export const isVideo = (p) => /\.(mp4|webm)$/i.test(String(p));
/** The size limit of one file: video first, then media and binary data, then text and code. */
export const fileLimit = (p) => (isVideo(p) ? LIMITS.video : MEDIA_TYPES.includes(ext(p)) ? LIMITS.media : LIMITS.file);

const MAGIC = {
  wasm: [[0x00, 0x61, 0x73, 0x6d]], glb: [[0x67, 0x6c, 0x54, 0x46]], ogg: [[0x4f, 0x67, 0x67, 0x53]], oga: [[0x4f, 0x67, 0x67, 0x53]], opus: [[0x4f, 0x67, 0x67, 0x53]],
  flac: [[0x66, 0x4c, 0x61, 0x43]], woff: [[0x77, 0x4f, 0x46, 0x46]], woff2: [[0x77, 0x4f, 0x46, 0x32]], ttf: [[0, 1, 0, 0], [0x74, 0x72, 0x75, 0x65]], otf: [[0x4f, 0x54, 0x54, 0x4f]],
  ktx2: [[0xab, 0x4b, 0x54, 0x58, 0x20, 0x32, 0x30, 0xbb]], ico: [[0, 0, 1, 0], [0x89, 0x50, 0x4e, 0x47]], aac: [[0x41, 0x44, 0x49, 0x46], [0x49, 0x44, 0x33]],
};
const MAGIC_NAME = { wasm: 'WebAssembly', glb: 'glTF binary (.glb)', ogg: 'Ogg', oga: 'Ogg', opus: 'Ogg', flac: 'FLAC', woff: 'WOFF', woff2: 'WOFF2', ttf: 'TrueType', otf: 'OpenType', ktx2: 'KTX2', ico: 'icon', aac: 'AAC', avif: 'AVIF', m4a: 'M4A' };
/** '' when a binary file starts the way its type says, else the type name (same as platform.rs magic_problem). */
export function magicProblem(p, b) {
  const e = ext(p);
  if (!b) return '';
  const starts = (m) => b.length >= m.length && m.every((x, i) => b[i] === x);
  if (e === 'avif' || e === 'm4a') return b.length > 12 && b[4] === 0x66 && b[5] === 0x74 && b[6] === 0x79 && b[7] === 0x70 ? '' : MAGIC_NAME[e];
  if (e === 'aac' && b.length > 2 && b[0] === 0xff && (b[1] & 0xf0) === 0xf0) return '';
  const m = MAGIC[e];
  if (!m) return '';
  return m.some(starts) ? '' : MAGIC_NAME[e];
}

/** Script types a browser never runs as code (shaders, JSON data, JSON-LD, text templates). */
export function inertScriptType(t) {
  const v = String(t || '').split(';')[0].trim().toLowerCase();
  return v.startsWith('x-shader/') || v.startsWith('text/x-') || ['application/json', 'application/ld+json', 'text/plain', 'text/template', 'text/html', 'x-template'].includes(v);
}
/** True when an import map only maps names to files of this bundle and holds only imports and scopes. */
export function importMapOk(body) {
  let v;
  try { v = JSON.parse(String(body).trim()); } catch { return false; }
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
  if (Object.keys(v).some((k) => k !== 'imports' && k !== 'scopes')) return false;
  const local = (x) => typeof x === 'string' && x.trim() && !x.trim().startsWith('//') && !x.includes('..') && !/^[A-Za-z][A-Za-z0-9+.-]*:/.test(x.trim());
  const mapOk = (m) => !!m && typeof m === 'object' && !Array.isArray(m) && Object.entries(m).every(([k, x]) => !k.includes('://') && local(x));
  const imports = v.imports === undefined || mapOk(v.imports);
  const scopes = v.scopes === undefined || (!!v.scopes && typeof v.scopes === 'object' && Object.entries(v.scopes).every(([k, m]) => local(k) && mapOk(m)));
  return imports && scopes;
}
/** The HTML with outside links on <a> and <area> left out of the source check (they open through Covex). */
export const withoutOutsideLinks = (html) => String(html).replace(/(<a(?:rea)?\b[^>]*?\s)href\s*=\s*(["']?)\s*(?:https?:|mailto:)/gi, '$1x-outside-link=$2');
export const limitText = (p) => `${fileLimit(p) / (1024 * 1024)} MB`;

/** True when the first bytes are those of the video type the name says (mp4: ftyp at byte 4, webm: EBML header). */
export function videoBytesOk(p, b) {
  if (!isVideo(p)) return true;
  if (!b || b.length < 13) return false;
  if (/\.mp4$/i.test(p)) return b[4] === 0x66 && b[5] === 0x74 && b[6] === 0x79 && b[7] === 0x70;
  return b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3;
}

export function pathOk(p) {
  return !!p && p.length <= 200 && !p.startsWith('/') && !p.includes('..') && !p.includes('//') && /^[A-Za-z0-9._\-/]+$/.test(p);
}
export const typeOk = (p) => TYPES.includes(String(p).split('.').pop().toLowerCase());

export function hasInlineScript(html) {
  const raw = String(html);
  const low = raw.toLowerCase();
  let at = 0;
  for (;;) {
    const start = low.indexOf('<script', at);
    if (start < 0) return false;
    const close = low.indexOf('>', start);
    if (close < 0) return true;
    const tag = low.slice(start, close);
    const end = low.indexOf('</script', close + 1);
    const body = low.slice(close + 1, end < 0 ? low.length : end);
    const src = /\ssrc\s*=/.test(tag);
    const tm = /\stype\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(tag);
    const type = tm ? (tm[1] ?? tm[2] ?? tm[3] ?? '') : '';
    const inert = !src && inertScriptType(type);
    const map = !src && type.trim().toLowerCase() === 'importmap' && importMapOk(raw.slice(close + 1, end < 0 ? low.length : end));
    if (!inert && !map && (!src || body.trim())) return true;
    at = Math.max(end < 0 ? low.length : end, start + 7);
  }
}

/** Plain sentences for everything the server would refuse. Empty when the bundle is fine. */
export function checkBundle(files, entry) {
  const problems = [];
  const paths = Object.keys(files);
  if (!paths.length || paths.length > LIMITS.files) problems.push(`An event has 1 to ${LIMITS.files} files.`);
  if (!files[entry] || !entry.endsWith('.html')) problems.push('The entry must be an .html file in the bundle.');
  let total = 0;
  for (const p of paths) {
    const b = files[p];
    total += b.length;
    if (!pathOk(p)) problems.push(`${p}: file names use letters, digits, dot, dash, underscore and folders.`);
    if (!typeOk(p)) problems.push(`${p}: this file type is not allowed.`);
    if (b.length > fileLimit(p)) problems.push(`${p} is larger than ${limitText(p)}.`);
    if (!videoBytesOk(p, b)) problems.push(`${p} is not a real ${/\.mp4$/i.test(p) ? 'MP4' : 'WebM'} file.`);
    const kind = typeOk(p) ? magicProblem(p, b) : '';
    if (kind) problems.push(`${p} is not a real ${kind} file.`);
    if (/\.html$/i.test(p)) {
      const t = new TextDecoder().decode(b);
      if (/<script\b[^>]*\btype\s*=\s*["']?importmap/i.test(t)) problems.push(`${p}: import maps do not run in Covex event interfaces. Import by relative path instead, for example import * as THREE from './lib/three.module.js'.`);
      if (hasInlineScript(t)) problems.push(`${p}: put scripts in .js files and load them with <script src>. Shaders, JSON and import maps of bundle files may stay in the page.`);
      if (/<[^>]+\son[a-z]+\s*=/i.test(t)) problems.push(`${p}: use addEventListener in a .js file instead of inline handlers.`);
      if (/(?:src|href|action|formaction|poster|data)\s*=\s*["']?\s*(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(withoutOutsideLinks(t.replace(/data:image\//gi, 'data-image/')))) problems.push(`${p}: sources must point inside the bundle. Only links (<a href>) may go to an outside page; they open through the Covex page.`);
    }
  }
  if (total > LIMITS.total) problems.push(`The event files are larger than ${LIMITS.total / 1_000_000} MB.`);
  return problems;
}

export function manifestDigest(entry, files) {
  let s = `${entry}\n`;
  for (const p of Object.keys(files).sort()) s += `${p} ${files[p].length} ${sha256Hex(files[p])}\n`;
  return sha256Hex(new TextEncoder().encode(s));
}

export function toBase64(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

/** Drops one shared top folder and hidden files or folders (names starting with a dot, and __MACOSX). */
export function tidyPaths(entries) {
  const hidden = (p) => !p || p.endsWith('/') || p.split('/').some((seg) => seg.startsWith('.') || seg === '__MACOSX');
  const kept = entries.map(([p, bytes]) => [String(p).replace(/\\/g, '/').replace(/^\.\//, ''), bytes]).filter(([p]) => !hidden(p));
  const first = kept[0]?.[0].split('/') || [];
  const strip = first.length > 1 && kept.every(([r]) => r.startsWith(`${first[0]}/`)) ? first[0].length + 1 : 0;
  const out = {};
  for (const [p, bytes] of kept) out[p.slice(strip)] = bytes;
  return out;
}

/** From an <input type=file webkitdirectory multiple> FileList: { path: Uint8Array }, root folder dropped. */
export async function readFolder(fileList) {
  const list = Array.from(fileList || []);
  const entries = [];
  for (const f of list) entries.push([f.webkitRelativePath || f.name, new Uint8Array(await f.arrayBuffer())]);
  return tidyPaths(entries);
}

/** From a plain <input type=file multiple>: each file keeps its relative name (its own name when the
 * browser gives no folder), so a flat site of index.html, scripts and styles works as picked. */
export const readFiles = readFolder;

const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
export function crc32(b) { let c = 0xffffffff; for (let i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }

async function inflateRaw(bytes, max) {
  const ds = new DecompressionStream('deflate-raw');
  const reader = new Blob([bytes]).stream().pipeThrough(ds).getReader();
  const parts = []; let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    n += value.length;
    if (n > max) { await reader.cancel().catch(() => {}); throw new Error(`A file in the zip unpacks to more than ${Math.round(max / 1048576)} MB.`); }
    parts.push(value);
  }
  const out = new Uint8Array(n); let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

/** Unpacks a.zip in the browser into { files, problems } (stored and deflated entries only).
 * buildform G14: one bad file no longer stops the read. Each file that is encrypted, too large, in an
 * unknown method or with a wrong checksum is left out and named in `problems`, and every other file
 * is read, so the bundle check can list everything at once. Only a zip that cannot be read at all
 * (not a zip, split or zip64, a damaged directory) still throws. */
export async function readZipReport(input) {
  const b = input instanceof Uint8Array ? input : new Uint8Array(await input.arrayBuffer());
  if (b.length > 2 * LIMITS.total) throw new Error(`The zip is larger than ${(2 * LIMITS.total) / 1048576} MB.`);
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let eocd = -1;
  for (let i = b.length - 22; i >= Math.max(0, b.length - 22 - 65535); i--) if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error('This is not a zip file.');
  const count = dv.getUint16(eocd + 10, true);
  const cdOff = dv.getUint32(eocd + 16, true);
  if (dv.getUint16(eocd + 4, true) !== 0 || count === 0xffff || cdOff === 0xffffffff) throw new Error('Split and zip64 archives are not supported. Make a plain zip.');
  if (count > LIMITS.files * 2) throw new Error(`An event has 1 to ${LIMITS.files} files.`);
  const entries = []; const problems = []; let at = cdOff; let total = 0; let over = false;
  for (let k = 0; k < count; k++) {
    if (at + 46 > b.length || dv.getUint32(at, true) !== 0x02014b50) throw new Error('The zip directory is damaged.');
    const flags = dv.getUint16(at + 8, true); const method = dv.getUint16(at + 10, true);
    const crc = dv.getUint32(at + 16, true); const csize = dv.getUint32(at + 20, true); const usize = dv.getUint32(at + 24, true);
    const nlen = dv.getUint16(at + 28, true); const elen = dv.getUint16(at + 30, true); const clen = dv.getUint16(at + 32, true);
    const loc = dv.getUint32(at + 42, true);
    const name = new TextDecoder().decode(b.subarray(at + 46, at + 46 + nlen));
    at += 46 + nlen + elen + clen;
    if (name.endsWith('/')) continue;
    if (name.split('/').some((seg) => seg.startsWith('.') || seg === '__MACOSX')) continue;
    if (flags & 1) { problems.push(`${name}: encrypted files cannot be read.`); continue; }
    if (csize === 0xffffffff || usize === 0xffffffff) { problems.push(`${name}: zip64 entries are not supported. Make a plain zip.`); continue; }
    if (method !== 0 && method !== 8) { problems.push(`${name}: only stored or deflated files can be read.`); continue; }
    if (usize > fileLimit(name)) { problems.push(`${name} is larger than ${limitText(name)}.`); total += usize; continue; }
    if (loc + 30 > b.length || dv.getUint32(loc, true) !== 0x04034b50) { problems.push(`${name}: this part of the zip is damaged.`); continue; }
    const start = loc + 30 + dv.getUint16(loc + 26, true) + dv.getUint16(loc + 28, true);
    if (start + csize > b.length) { problems.push(`${name}: this part of the zip is damaged.`); continue; }
    const raw = b.subarray(start, start + csize);
    let data;
    try { data = method === 0 ? raw.slice() : await inflateRaw(raw, fileLimit(name)); } catch (e) { problems.push(`${name}: ${String(e.message || e)}`); continue; }
    if (data.length !== usize || crc32(data) !== crc) { problems.push(`${name}: the checksum does not match.`); continue; }
    total += data.length;
    if (total > LIMITS.total && !over) { over = true; problems.push(`The event files are larger than ${LIMITS.total / 1_000_000} MB.`); }
    if (!over) entries.push([name, data]);
  }
  return { files: tidyPaths(entries), problems };
}

/** Unpacks a.zip into { path: Uint8Array }. Throws the first problem; readZipReport lists them all. */
export async function readZip(input) {
  const r = await readZipReport(input);
  if (r.problems.length) throw new Error(r.problems[0]);
  return r.files;
}

export function filesForUpload(files) {
  const out = {};
  for (const p of Object.keys(files).sort()) out[p] = toBase64(files[p]);
  return out;
}
