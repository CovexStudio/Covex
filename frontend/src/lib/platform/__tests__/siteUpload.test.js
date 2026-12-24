import { describe, expect, it } from 'vitest';
import { deflateRawSync } from 'node:zlib';
import { readZip, readFiles, readFolder, tidyPaths, crc32, checkBundle, manifestDigest } from '../bundle.js';

const enc = new TextEncoder();
// A tiny zip writer for the tests: stored or deflated entries, optional damage.
function zip(entries, { deflate = true, badCrc = false, encrypted = false } = {}) {
  const locals = []; const central = []; let off = 0;
  for (const [name, text] of entries) {
    const data = typeof text === 'string' ? enc.encode(text) : text;
    const body = deflate ? new Uint8Array(deflateRawSync(data)) : data;
    const n = enc.encode(name);
    const crc = badCrc ? (crc32(data) ^ 1) >>> 0 : crc32(data);
    const lh = new DataView(new ArrayBuffer(30));
    lh.setUint32(0, 0x04034b50, true); lh.setUint16(4, 20, true); lh.setUint16(6, encrypted ? 1 : 0, true); lh.setUint16(8, deflate ? 8 : 0, true);
    lh.setUint32(14, crc, true); lh.setUint32(18, body.length, true); lh.setUint32(22, data.length, true); lh.setUint16(26, n.length, true);
    const ch = new DataView(new ArrayBuffer(46));
    ch.setUint32(0, 0x02014b50, true); ch.setUint16(4, 20, true); ch.setUint16(6, 20, true); ch.setUint16(8, encrypted ? 1 : 0, true); ch.setUint16(10, deflate ? 8 : 0, true);
    ch.setUint32(16, crc, true); ch.setUint32(20, body.length, true); ch.setUint32(24, data.length, true); ch.setUint16(28, n.length, true); ch.setUint32(42, off, true);
    locals.push(new Uint8Array(lh.buffer), n, body); central.push(new Uint8Array(ch.buffer), n);
    off += 30 + n.length + body.length;
  }
  const cdSize = central.reduce((a, x) => a + x.length, 0);
  const e = new DataView(new ArrayBuffer(22));
  e.setUint32(0, 0x06054b50, true); e.setUint16(8, entries.length, true); e.setUint16(10, entries.length, true); e.setUint32(12, cdSize, true); e.setUint32(16, off, true);
  const parts = [...locals, ...central, new Uint8Array(e.buffer)];
  const out = new Uint8Array(parts.reduce((a, x) => a + x.length, 0)); let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}
const site = [['site/index.html', '<!doctype html><script src="app.js"></script>'], ['site/app.js', 'console.log(1)'], ['site/img/a.svg', '<svg xmlns="http://www.w3.org/2000/svg"/>'], ['site/.DS_Store', 'x'], ['__MACOSX/site/._app.js', 'x'], ['site/img/', '']];

describe('site upload: files and zip read the same way as a folder', () => {
  it('unpacks a deflated zip, drops the shared folder and hidden files, keeps subfolders', async () => {
    const files = await readZip(zip(site));
    expect(Object.keys(files).sort()).toEqual(['app.js', 'img/a.svg', 'index.html']);
    expect(new TextDecoder().decode(files['app.js'])).toBe('console.log(1)');
    expect(checkBundle(files, 'index.html')).toEqual([]);
  });
  it('reads stored entries too, and gives the same manifest as the folder pick', async () => {
    const a = await readZip(zip(site, { deflate: false }));
    const b = await readFolder(site.filter(([n]) => !n.endsWith('/')).map(([n, t]) => ({ webkitRelativePath: n, name: n.split('/').pop(), arrayBuffer: async () => enc.encode(t).buffer })));
    expect(manifestDigest('index.html', a)).toBe(manifestDigest('index.html', b));
  });
  it('keeps plain picked files under their own names', async () => {
    const list = [['index.html', '<p>x</p>'], ['app.js', '1'], ['style.css', 'a{}']].map(([n, t]) => ({ name: n, webkitRelativePath: '', arrayBuffer: async () => enc.encode(t).buffer }));
    expect(Object.keys(await readFiles(list)).sort()).toEqual(['app.js', 'index.html', 'style.css']);
  });
  it('refuses damaged, encrypted, oversized and non zip input', async () => {
    await expect(readZip(zip(site, { badCrc: true }))).rejects.toThrow(/checksum/);
    await expect(readZip(zip(site, { encrypted: true }))).rejects.toThrow(/encrypted/);
    await expect(readZip(enc.encode('not a zip at all, just text'))).rejects.toThrow(/not a zip/);
    const big = new Uint8Array(16 * 1024 * 1024 + 1);
    await expect(readZip(zip([['index.html', big]]))).rejects.toThrow(/16 MB/);
  });
  it('stops a small zip that would unpack past its declared size', async () => {
    const z = zip([['index.html', new Uint8Array(5 * 1024 * 1024)]]);
    // Lie about the size in the central directory: the unpacked stream is still capped.
    const dv = new DataView(z.buffer); const cd = dv.getUint32(z.length - 6, true);
    dv.setUint32(cd + 24, 100, true);
    await expect(readZip(z)).rejects.toThrow(/more than 16 MB|larger than 16 MB|checksum/);
  });
  it('tidies Windows separators', () => {
    expect(Object.keys(tidyPaths([['s\\index.html', new Uint8Array(1)], ['s\\a.js', new Uint8Array(1)]]))).toEqual(['index.html', 'a.js']);
  });
});
