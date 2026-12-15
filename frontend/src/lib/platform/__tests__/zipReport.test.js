// buildform G14: a zip with several bad files names every one of them and keeps the good ones.
import { describe, it, expect } from 'vitest';
import { readZipReport, readZip } from '../bundle.js';

function crc32(b) { let c = ~0; for (const x of b) { c ^= x; for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1)); } return ~c >>> 0; }
function zip(entries) {
  const enc = new TextEncoder(); const parts = []; const dir = []; let off = 0;
  for (const e of entries) {
    const name = enc.encode(e.name); const data = typeof e.data === 'string' ? enc.encode(e.data) : e.data;
    const crc = e.badCrc ? 1 : crc32(data); const flags = e.encrypted ? 1 : 0; const method = e.method ?? 0;
    const h = new DataView(new ArrayBuffer(30));
    h.setUint32(0, 0x04034b50, true); h.setUint16(6, flags, true); h.setUint16(8, method, true); h.setUint32(14, crc, true); h.setUint32(18, data.length, true); h.setUint32(22, data.length, true); h.setUint16(26, name.length, true);
    parts.push(new Uint8Array(h.buffer), name, data);
    const c = new DataView(new ArrayBuffer(46));
    c.setUint32(0, 0x02014b50, true); c.setUint16(8, flags, true); c.setUint16(10, method, true); c.setUint32(16, crc, true); c.setUint32(20, data.length, true); c.setUint32(24, data.length, true); c.setUint16(28, name.length, true); c.setUint32(42, off, true);
    dir.push(new Uint8Array(c.buffer), name);
    off += 30 + name.length + data.length;
  }
  const dirLen = dir.reduce((n, p) => n + p.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true); end.setUint16(8, entries.length, true); end.setUint16(10, entries.length, true); end.setUint32(12, dirLen, true); end.setUint32(16, off, true);
  const all = [...parts, ...dir, new Uint8Array(end.buffer)];
  const out = new Uint8Array(all.reduce((n, p) => n + p.length, 0)); let at = 0; for (const p of all) { out.set(p, at); at += p.length; }
  return out;
}

describe('readZipReport', () => {
  it('lists every bad file and reads the rest', async () => {
    const z = zip([
      { name: 'index.html', data: '<p>hi</p>' },
      { name: 'a.js', data: 'x', badCrc: true },
      { name: 'b.css', data: 'y', encrypted: true },
      { name: 'c.txt', data: 'z', method: 12 },
      { name: 'style.css', data: 'p{}' },
    ]);
    const r = await readZipReport(z);
    expect(Object.keys(r.files).sort()).toEqual(['index.html', 'style.css']);
    expect(r.problems).toHaveLength(3);
    expect(r.problems.join(' ')).toMatch(/a\.js.*checksum/);
    expect(r.problems.join(' ')).toMatch(/b\.css.*encrypted/);
    expect(r.problems.join(' ')).toMatch(/c\.txt.*stored or deflated/);
    await expect(readZip(z)).rejects.toThrow(/a\.js/);
  });
  it('still refuses what is not a zip', async () => {
    await expect(readZipReport(new Uint8Array([1, 2, 3]))).rejects.toThrow(/not a zip/);
  });
});
