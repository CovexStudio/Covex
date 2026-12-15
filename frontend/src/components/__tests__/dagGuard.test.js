import { describe, expect, it } from 'vitest';
import { guardFrameCanvas } from '../DagBackground.jsx';

function fakeWin() {
  class ImageData { constructor(w, h) { this.width = w; this.height = h; this.data = new Uint8ClampedArray(w * h * 4); } }
  class CanvasRenderingContext2D {
    constructor(canvas) { this.canvas = canvas; }
    getImageData(x, y, w, h) {
      if (!w || !h) throw new Error('IndexSizeError');
      if (x > 1e6) throw new Error('boom');
      return new ImageData(w, h);
    }
  }
  class HTMLCanvasElement {
    constructor() { this.width = 10; this.height = 10; }
    getContext(type, opts) { this.lastOpts = opts; return new CanvasRenderingContext2D(this); }
  }
  return { ImageData, CanvasRenderingContext2D, HTMLCanvasElement };
}

describe('R4-G8 background canvas reads are guarded', () => {
  it('a zero-sized read returns a blank pixel instead of throwing', () => {
    const win = fakeWin();
    expect(guardFrameCanvas(win)).toBe(true);
    const canvas = new win.HTMLCanvasElement();
    const ctx = canvas.getContext('2d');
    expect(canvas.lastOpts).toEqual({ willReadFrequently: true });
    expect(ctx.getImageData(0, 0, 0, 5).width).toBe(1);
    expect(ctx.getImageData(2e6, 0, 1, 1).width).toBe(1);
    expect(ctx.getImageData(0, 0, 2, 2).width).toBe(2);
    canvas.width = 0;
    expect(ctx.getImageData(0, 0, 2, 2).width).toBe(1);
  });

  it('installs once and survives a missing window', () => {
    const win = fakeWin();
    expect(guardFrameCanvas(win)).toBe(true);
    expect(guardFrameCanvas(win)).toBe(false);
    expect(guardFrameCanvas(null)).toBe(false);
  });
});
