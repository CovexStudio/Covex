// cover from code and font conversion helpers.
import { describe, it, expect } from 'vitest';
import zlib from 'node:zlib';
import { coverSvg, BLANK_COVER } from '../coverCode.js';
import { fontKind, woffToSfnt, toWoff2, familyFromFile } from '../fontConvert.js';

const files = { 'assets/a.png': { bytes: new Uint8Array([137, 80, 78, 71]) }, 'assets/f.woff2': { bytes: new Uint8Array([119, 79, 70, 50]) } };

describe('cover from code', () => {
  it('sizes the root to 1600 by 1000 and keeps a blank cover blank', () => {
    const { svg, problems } = coverSvg(BLANK_COVER, {});
    expect(problems).toEqual([]);
    expect(svg).toMatch(/<svg width="1600" height="1000"/);
    expect(coverSvg('<svg width="10" height="10"><rect/></svg>').svg).toMatch(/^<svg viewBox="0 0 1600 1000" width="1600" height="1000" xmlns="http:\/\/www.w3.org\/2000\/svg">/);
  });
  it('puts local images and fonts inside and names what is missing or outside', () => {
    const src = '<svg><style>@font-face{font-family:X;src:url(assets/f.woff2)}</style><image href="./assets/a.png"/><image href="assets/none.png"/><image href="https://x.test/y.png"/></svg>';
    const { svg, problems, missing } = coverSvg(src, files);
    expect(svg).toContain('href="data:image/png;base64,iVBORw=="');
    expect(svg).toContain('url("data:font/woff2;base64,');
    expect(missing).toEqual(['assets/none.png']);
    expect(problems.join(' ')).toContain('https://x.test/y.png');
  });
  it('asks for an svg root', () => {
    expect(coverSvg('<div></div>').problems[0]).toContain('<svg>');
  });
});

function woff(tables) {
  const n = tables.length;
  let at = 44 + 20 * n; const parts = []; const dir = [];
  for (const t of tables) {
    const comp = t.compress ? new Uint8Array(zlib.deflateSync(Buffer.from(t.data))) : t.data;
    dir.push({ tag: t.tag, offset: at, comp: comp.length, orig: t.data.length });
    parts.push(comp); at += (comp.length + 3) & ~3;
  }
  const out = new Uint8Array(at); const dv = new DataView(out.buffer);
  out.set(new TextEncoder().encode('wOFF'), 0); dv.setUint32(4, 0x00010000); dv.setUint32(8, at); dv.setUint16(12, n);
  dir.forEach((d, i) => { const o = 44 + 20 * i; out.set(new TextEncoder().encode(d.tag), o); dv.setUint32(o + 4, d.offset); dv.setUint32(o + 8, d.comp); dv.setUint32(o + 12, d.orig); dv.setUint32(o + 16, 7); out.set(parts[i], d.offset); });
  return out;
}
const inflate = async (u8) => new Uint8Array(zlib.inflateSync(Buffer.from(u8)));

describe('font conversion', () => {
  it('knows a font from its first bytes', () => {
    expect(fontKind(new Uint8Array([0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]))).toBe('ttf');
    expect(fontKind(new TextEncoder().encode('OTTO00000000'))).toBe('otf');
    expect(fontKind(new TextEncoder().encode('wOF200000000'))).toBe('woff2');
    expect(fontKind(new TextEncoder().encode('hello world!'))).toBe('');
  });
  it('unwraps a WOFF with packed and plain tables', async () => {
    const a = new Uint8Array(100).fill(3); const b = new Uint8Array([1, 2, 3, 4, 5]);
    const sfnt = await woffToSfnt(woff([{ tag: 'glyf', data: a, compress: true }, { tag: 'head', data: b }]), inflate);
    expect(fontKind(sfnt)).toBe('ttf');
    const dv = new DataView(sfnt.buffer);
    expect(dv.getUint16(4)).toBe(2);
    const off0 = dv.getUint32(12 + 8); expect(Array.from(sfnt.subarray(off0, off0 + 100))).toEqual(Array.from(a));
    const off1 = dv.getUint32(28 + 8); expect(Array.from(sfnt.subarray(off1, off1 + 5))).toEqual([1, 2, 3, 4, 5]);
  });
  it('passes WOFF2 through and compresses the rest', async () => {
    const w2 = new TextEncoder().encode('wOF2xxxxxxxxxxxx');
    expect(await toWoff2(w2)).toBe(w2);
    const ttf = new Uint8Array([0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 9]);
    const got = await toWoff2(ttf, { compress: async (x) => new Uint8Array([x.length]) });
    expect(Array.from(got)).toEqual([13]);
    await expect(toWoff2(new Uint8Array(20))).rejects.toThrow('not a TTF');
  });
  it('names a family from the file', () => {
    expect(familyFromFile('assets/my-font_Bold.ttf')).toBe('my font Bold');
  });
});

describe('woff2 writer', () => {
  it('writes a Brotli stream any decoder reads back', async () => {
    const { brotliStored } = await import('../fontConvert.js');
    const data = new Uint8Array(150000).map((_, i) => (i * 7) & 255);
    expect(Buffer.compare(zlib.brotliDecompressSync(Buffer.from(brotliStored(data))), Buffer.from(data))).toBe(0);
    expect(zlib.brotliDecompressSync(Buffer.from(brotliStored(new Uint8Array(0)))).length).toBe(0);
  });
  it('wraps every table of a font and keeps loca after glyf', async () => {
    const { sfntToWoff2 } = await import('../fontConvert.js');
    const tags = ['OS/2', 'glyf', 'head', 'loca'];
    const datas = [new Uint8Array(10).fill(1), new Uint8Array(33).fill(2), new Uint8Array(54).fill(3), new Uint8Array(8).fill(4)];
    let off = 12 + 16 * 4; const offs = datas.map((d) => { const o = off; off += (d.length + 3) & ~3; return o; });
    const sf = new Uint8Array(off); const dv = new DataView(sf.buffer);
    dv.setUint32(0, 0x00010000); dv.setUint16(4, 4);
    tags.forEach((t, i) => { sf.set(new TextEncoder().encode(t), 12 + 16 * i); dv.setUint32(12 + 16 * i + 8, offs[i]); dv.setUint32(12 + 16 * i + 12, datas[i].length); sf.set(datas[i], offs[i]); });
    const w = sfntToWoff2(sf);
    const wv = new DataView(w.buffer);
    expect(new TextDecoder().decode(w.subarray(0, 4))).toBe('wOF2');
    expect(wv.getUint32(8)).toBe(w.length);
    expect(wv.getUint16(12)).toBe(4);
    expect(wv.getUint32(16)).toBe(off);
    const dirTags = []; let p = 48;
    for (let i = 0; i < 4; i += 1) { const f = w[p]; dirTags.push([new TextDecoder().decode(w.subarray(p + 1, p + 5)), f >> 6]); p += 5; while (w[p] & 0x80) p += 1; p += 1; }
    expect(dirTags).toEqual([['OS/2', 0], ['glyf', 3], ['loca', 3], ['head', 0]]);
    const comp = w.subarray(p, p + wv.getUint32(20));
    const raw = zlib.brotliDecompressSync(Buffer.from(comp));
    expect(raw.length).toBe(10 + 33 + 8 + 54);
    expect(raw[10]).toBe(2); expect(raw[43]).toBe(4); expect(raw[51]).toBe(3);
  });
});
