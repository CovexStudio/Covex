import { describe, expect, it } from 'vitest';
import { guardFrameCanvas } from '../DagBackground.jsx';

// grokbot3 CC-14 claim gaps: the OffscreenCanvas context is guarded like the element one.
function fakeWin() {
  class ImageData { constructor(w, h) { this.width = w; this.height = h; } }
  const read = function read(x, y, w, h) { if (!w || !h) throw new Error('IndexSizeError'); return new ImageData(w, h); };
  class CanvasRenderingContext2D { constructor(c) { this.canvas = c; } }
  CanvasRenderingContext2D.prototype.getImageData = read;
  class OffscreenCanvasRenderingContext2D { constructor(c) { this.canvas = c; } }
  OffscreenCanvasRenderingContext2D.prototype.getImageData = read;
  class OffscreenCanvas { constructor(w, h) { this.width = w; this.height = h; } getContext(t, o) { this.lastOpts = o; return new OffscreenCanvasRenderingContext2D(this); } }
  return { ImageData, CanvasRenderingContext2D, OffscreenCanvasRenderingContext2D, OffscreenCanvas };
}

describe('offscreen canvas reads are guarded', () => {
  it('a zero width offscreen read returns a blank pixel', () => {
    const win = fakeWin();
    expect(guardFrameCanvas(win)).toBe(true);
    const c = new win.OffscreenCanvas(10, 10);
    const ctx = c.getContext('2d');
    expect(c.lastOpts).toEqual({ willReadFrequently: true });
    expect(ctx.getImageData(0, 0, 0, 4).width).toBe(1);
    expect(ctx.getImageData(0, 0, 3, 3).width).toBe(3);
    c.width = 0;
    expect(ctx.getImageData(0, 0, 3, 3).width).toBe(1);
  });
});
