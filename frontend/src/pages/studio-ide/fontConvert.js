// fontConvert.js. Covex sites carry fonts as WOFF2. An uploaded TTF, OTF or WOFF is
// turned into WOFF2 in the browser: its tables are carried as they are in a stored Brotli stream.
const u32 = (b, o) => ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;
const u16 = (b, o) => (b[o] << 8) | b[o + 1];
const tag = (b, o) => String.fromCharCode(b[o], b[o + 1], b[o + 2], b[o + 3]);

/** woff2, woff, ttf or otf from the first bytes, or '' when it is not a font. */
export function fontKind(bytes) {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || []);
  if (b.length < 12) return '';
  const t = tag(b, 0);
  if (t === 'wOF2') return 'woff2';
  if (t === 'wOFF') return 'woff';
  if (t === 'OTTO') return 'otf';
  if (u32(b, 0) === 0x00010000 || t === 'true') return 'ttf';
  return '';
}

async function inflateZlib(data) {
  if (typeof DecompressionStream === 'undefined') throw new Error('This browser cannot unpack WOFF fonts. Upload the TTF or OTF.');
  const out = new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate')));
  return new Uint8Array(await out.arrayBuffer());
}

/** WOFF 1 back to the TrueType or OpenType file it wraps. */
export async function woffToSfnt(bytes, inflate = inflateZlib) {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (tag(b, 0) !== 'wOFF') throw new Error('This is not a WOFF font.');
  const flavor = u32(b, 4);
  const n = u16(b, 12);
  if (!n || n > 200) throw new Error('This WOFF font has no readable tables.');
  const tables = [];
  for (let i = 0; i < n; i += 1) {
    const o = 44 + i * 20;
    const t = { tag: b.subarray(o, o + 4), offset: u32(b, o + 4), comp: u32(b, o + 8), orig: u32(b, o + 12), sum: u32(b, o + 16) };
    if (t.offset + t.comp > b.length) throw new Error('This WOFF font is cut short.');
    const raw = b.subarray(t.offset, t.offset + t.comp);
    t.data = t.comp < t.orig ? await inflate(raw) : raw;
    if (t.data.length !== t.orig) throw new Error('A table of this WOFF font did not unpack.');
    tables.push(t);
  }
  let size = 12 + 16 * n;
  for (const t of tables) size += (t.orig + 3) & ~3;
  const out = new Uint8Array(size);
  const dv = new DataView(out.buffer);
  let p2 = 1; let e = 0; while (p2 * 2 <= n) { p2 *= 2; e += 1; }
  dv.setUint32(0, flavor); dv.setUint16(4, n); dv.setUint16(6, p2 * 16); dv.setUint16(8, e); dv.setUint16(10, n * 16 - p2 * 16);
  let at = 12 + 16 * n;
  tables.forEach((t, i) => {
    const d = 12 + i * 16;
    out.set(t.tag, d); dv.setUint32(d + 4, t.sum); dv.setUint32(d + 8, at); dv.setUint32(d + 12, t.orig);
    out.set(t.data, at);
    at += (t.orig + 3) & ~3;
  });
  return out;
}

/** Brotli stream of stored (uncompressed) meta-blocks. Valid for every Brotli decoder and needs no
 *  encoder library; the font stays the size of the original. */
export function brotliStored(data) {
  const out = [];
  let acc = 0; let n = 0;
  const bits = (v, k) => { for (let i = 0; i < k; i += 1) { acc |= ((v >> i) & 1) << n; n += 1; if (n === 8) { out.push(acc); acc = 0; n = 0; } } };
  const pad = () => { if (n) { out.push(acc); acc = 0; n = 0; } };
  bits(0, 1); // WBITS 16
  for (let at = 0; at < data.length; at += 65536) {
    const len = Math.min(65536, data.length - at);
    bits(0, 1); bits(0, 2); bits(len - 1, 16); bits(1, 1); // not last, 4 nibbles, MLEN-1, uncompressed
    pad();
    for (let i = 0; i < len; i += 1) out.push(data[at + i]);
  }
  bits(1, 1); bits(1, 1); pad(); // last, empty
  return new Uint8Array(out);
}

function base128(v) {
  const out = [];
  do { out.unshift(v & 0x7f); v = Math.floor(v / 128); } while (v > 0);
  for (let i = 0; i < out.length - 1; i += 1) out[i] |= 0x80;
  return out;
}

/** TrueType or OpenType to WOFF2 with no table transforms (glyf and loca carried as they are). */
export function sfntToWoff2(sfnt) {
  const b = sfnt instanceof Uint8Array ? sfnt : new Uint8Array(sfnt);
  const flavor = u32(b, 0);
  const n = u16(b, 4);
  if (!n || 12 + 16 * n > b.length) throw new Error('This font has no readable tables.');
  let tables = [];
  for (let i = 0; i < n; i += 1) {
    const o = 12 + 16 * i;
    const off = u32(b, o + 8); const len = u32(b, o + 12);
    if (off + len > b.length) throw new Error('This font file is cut short.');
    tables.push({ tag: tag(b, o), data: b.subarray(off, off + len) });
  }
  // loca right after glyf, as WOFF2 asks.
  const loca = tables.find((t) => t.tag === 'loca');
  if (loca && tables.some((t) => t.tag === 'glyf')) { tables = tables.filter((t) => t !== loca); tables.splice(tables.findIndex((t) => t.tag === 'glyf') + 1, 0, loca); }
  const dir = [];
  let raw = 0; let sfntSize = 12 + 16 * n;
  for (const t of tables) {
    const nullT = t.tag === 'glyf' || t.tag === 'loca' ? 3 : 0;
    dir.push(63 | (nullT << 6), ...[...t.tag].map((ch) => ch.charCodeAt(0)), ...base128(t.data.length));
    raw += t.data.length; sfntSize += (t.data.length + 3) & ~3;
  }
  const stream = new Uint8Array(raw);
  let at = 0; for (const t of tables) { stream.set(t.data, at); at += t.data.length; }
  const comp = brotliStored(stream);
  const total = (48 + dir.length + comp.length + 3) & ~3;
  const out = new Uint8Array(total);
  const dv = new DataView(out.buffer);
  out.set([0x77, 0x4f, 0x46, 0x32], 0);
  dv.setUint32(4, flavor); dv.setUint32(8, total); dv.setUint16(12, n); dv.setUint16(14, 0);
  dv.setUint32(16, sfntSize); dv.setUint32(20, comp.length); dv.setUint16(24, 1); dv.setUint16(26, 0);
  out.set(dir, 48);
  out.set(comp, 48 + dir.length);
  return out;
}

/** Any supported font as WOFF2 bytes. */
export async function toWoff2(bytes, { compress } = {}) {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const kind = fontKind(b);
  if (!kind) throw new Error('This file is not a TTF, OTF, WOFF or WOFF2 font.');
  if (kind === 'woff2') return b;
  const sfnt = kind === 'woff' ? await woffToSfnt(b) : b;
  const out = compress ? await compress(sfnt) : sfntToWoff2(sfnt);
  return out instanceof Uint8Array ? out : new Uint8Array(out);
}

/** A CSS family name from a file name: "my-font_Bold.ttf" to "my font Bold". */
export function familyFromFile(name) {
  return String(name || '').split('/').pop().replace(/\.[^.]+$/, '').replace(/[-_]+/g, ' ').replace(/[^A-Za-z0-9 ]/g, '').trim().slice(0, 40) || 'My font';
}
