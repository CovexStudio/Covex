import { describe, it, expect } from 'vitest';
import { checkBundle, fileLimit, videoBytesOk, isVideo, LIMITS } from '../bundle.js';

const mp4 = (n) => { const b = new Uint8Array(n); b.set([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d, 0, 0], 0); return b; };
const webm = (n) => { const b = new Uint8Array(n); b.set([0x1a, 0x45, 0xdf, 0xa3, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 0); return b; };

describe('video in a site', () => {
  it('knows video names and gives them a larger limit', () => {
    expect(isVideo('assets/a.MP4')).toBe(true);
    expect(isVideo('a.png')).toBe(false);
    expect(fileLimit('a.webm')).toBe(LIMITS.video);
    expect(fileLimit('a.png')).toBe(LIMITS.media);
    expect(fileLimit('a.js')).toBe(LIMITS.file);
    expect(LIMITS.video).toBeGreaterThan(LIMITS.file);
  });
  it('checks the first bytes', () => {
    expect(videoBytesOk('a.mp4', mp4(100))).toBe(true);
    expect(videoBytesOk('a.webm', webm(100))).toBe(true);
    expect(videoBytesOk('a.mp4', webm(100))).toBe(false);
    expect(videoBytesOk('a.webm', new Uint8Array(100))).toBe(false);
    expect(videoBytesOk('a.png', new Uint8Array(3))).toBe(true);
  });
  it('accepts a real mp4 over 2 MB and refuses a fake or oversized one', () => {
    const html = new TextEncoder().encode('<video src="assets/a.mp4"></video>');
    const ok = checkBundle({ 'index.html': html, 'assets/a.mp4': mp4(3 * 1024 * 1024) });
    expect(JSON.stringify(ok)).not.toMatch(/larger|not a real/);
    const fake = checkBundle({ 'index.html': html, 'assets/a.mp4': new Uint8Array(1000) });
    expect(JSON.stringify(fake)).toMatch(/not a real MP4/);
    const huge = checkBundle({ 'index.html': html, 'assets/a.mp4': mp4(LIMITS.video + 1) });
    expect(JSON.stringify(huge)).toMatch(/larger than 250 MB/);
  });
});
