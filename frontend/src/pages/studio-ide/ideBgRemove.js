// ideBgRemove.js. Background removal for the creator's own images, run fully in this browser.
// The cut out model is U-2-Net (u2netp, Apache 2.0) run by ONNX Runtime Web (MIT) as WebAssembly. Both are
// served by Covex itself from /vendor, so no picture leaves the creator's device and no key or paid service
// is used. A second, instant way keys out the colour around the picture's edges, for flat backgrounds.

export const ORT_URL = '/vendor/ort/ort.wasm.min.js';
export const ORT_DIR = '/vendor/ort/';
export const MODEL_URL = '/vendor/bgremove/u2netp.onnx';
const SIDE = 320;
const MAX_SIDE = 2400;
let ortP = null; let sessP = null;

function loadOrt() {
  if (typeof window === 'undefined') return Promise.reject(new Error('No browser.'));
  if (window.ort) return Promise.resolve(window.ort);
  if (!ortP) {
    ortP = new Promise((res, rej) => {
      const el = document.createElement('script');
      el.src = ORT_URL; el.async = true;
      el.onload = () => (window.ort ? res(window.ort) : rej(new Error('The cut out engine did not start.')));
      el.onerror = () => { ortP = null; rej(new Error('The cut out engine could not be loaded. Check the connection and try again.')); };
      document.head.appendChild(el);
    });
  }
  return ortP;
}
/** Loads the engine and the model once. onStep(text) reports progress in plain words. */
export function loadCutter(onStep = () => {}) {
  if (!sessP) {
    sessP = (async () => {
      onStep('Loading the cut out engine');
      const ort = await loadOrt();
      // The glue ships as .js, not .mjs: the site serves .mjs with a non script type.
      const base = typeof location === 'undefined' ? '' : location.origin;
      ort.env.wasm.wasmPaths = { mjs: base + ORT_DIR + 'ort-wasm-simd-threaded.js', wasm: base + ORT_DIR + 'ort-wasm-simd-threaded.wasm' };
      ort.env.wasm.numThreads = 1;
      ort.env.wasm.proxy = false;
      onStep('Loading the model, about 4.6 MB the first time');
      const session = await ort.InferenceSession.create(MODEL_URL, { executionProviders: ['wasm'], graphOptimizationLevel: 'all' });
      return { ort, session };
    })().catch((e) => { sessP = null; throw e; });
  }
  return sessP;
}

function canvasOf(w, h) {
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(w, h);
  const c = document.createElement('canvas'); c.width = w; c.height = h; return c;
}
export async function decodeImage(bytes, mime) {
  const blob = new Blob([bytes], { type: mime || 'image/png' });
  if (typeof createImageBitmap === 'function') { try { return await createImageBitmap(blob); } catch { /* fall back to an img */ } }
  const url = URL.createObjectURL(blob);
  try { const im = new Image(); im.decoding = 'async'; im.src = url; await im.decode(); return im; } finally { setTimeout(() => URL.revokeObjectURL(url), 2000); }
}
function fitSize(w, h) { const k = Math.min(1, MAX_SIDE / Math.max(w, h)); return [Math.max(1, Math.round(w * k)), Math.max(1, Math.round(h * k))]; }
async function toPng(c) {
  const blob = c.convertToBlob ? await c.convertToBlob({ type: 'image/png' }) : await new Promise((r) => c.toBlob(r, 'image/png'));
  return new Uint8Array(await blob.arrayBuffer());
}

/** The 320 by 320 network input, normalised the way U-2-Net was trained. */
export function toTensorData(rgba, n = SIDE) {
  const out = new Float32Array(3 * n * n);
  let max = 1;
  for (let k = 0; k < n * n; k += 1) max = Math.max(max, rgba[k * 4], rgba[k * 4 + 1], rgba[k * 4 + 2]);
  const mean = [0.485, 0.456, 0.406]; const std = [0.229, 0.224, 0.225];
  for (let k = 0; k < n * n; k += 1) for (let c = 0; c < 3; c += 1) out[c * n * n + k] = (rgba[k * 4 + c] / max - mean[c]) / std[c];
  return out;
}
/** Min max normalised mask with a soft contrast so edges stay clean but not jagged. */
export function maskFrom(pred) {
  let lo = Infinity; let hi = -Infinity;
  for (const v of pred) { if (v < lo) lo = v; if (v > hi) hi = v; }
  const span = hi - lo || 1;
  const m = new Uint8ClampedArray(pred.length);
  for (let k = 0; k < pred.length; k += 1) { const v = (pred[k] - lo) / span; m[k] = Math.round(255 * Math.min(1, Math.max(0, (v - 0.08) / 0.84))); }
  return m;
}

/** Cuts the subject out with the model. Returns PNG bytes with a clear background. */
export async function removeBackground(bytes, mime, onStep = () => {}) {
  const { ort, session } = await loadCutter(onStep);
  onStep('Finding the subject');
  const img = await decodeImage(bytes, mime);
  const [w, h] = fitSize(img.width, img.height);
  const small = canvasOf(SIDE, SIDE); const sx = small.getContext('2d');
  sx.imageSmoothingQuality = 'high'; sx.drawImage(img, 0, 0, SIDE, SIDE);
  const input = toTensorData(sx.getImageData(0, 0, SIDE, SIDE).data);
  const feeds = { [session.inputNames[0]]: new ort.Tensor('float32', input, [1, 3, SIDE, SIDE]) };
  const res = await session.run(feeds);
  const pred = res[session.outputNames[0]].data;
  const mask = maskFrom(pred);
  onStep('Cutting it out');
  const mc = canvasOf(SIDE, SIDE); const mx = mc.getContext('2d');
  const md = mx.createImageData(SIDE, SIDE);
  for (let k = 0; k < SIDE * SIDE; k += 1) { md.data[k * 4] = 255; md.data[k * 4 + 1] = 255; md.data[k * 4 + 2] = 255; md.data[k * 4 + 3] = mask[k]; }
  mx.putImageData(md, 0, 0);
  const out = canvasOf(w, h); const ox = out.getContext('2d');
  ox.imageSmoothingQuality = 'high';
  ox.drawImage(mc, 0, 0, w, h);
  ox.globalCompositeOperation = 'source-in';
  ox.drawImage(img, 0, 0, w, h);
  return { bytes: await toPng(out), w, h };
}

/** Keys out the colour found around the picture's edges, flood filling from the border. */
export function keyOut(data, w, h, tol = 40, soft = 18) {
  const px = (k) => [data[k * 4], data[k * 4 + 1], data[k * 4 + 2]];
  const edge = [];
  for (let x = 0; x < w; x += Math.max(1, Math.floor(w / 64))) edge.push(px(x), px((h - 1) * w + x));
  for (let y = 0; y < h; y += Math.max(1, Math.floor(h / 64))) edge.push(px(y * w), px(y * w + w - 1));
  const key = [0, 1, 2].map((c) => { const v = edge.map((e) => e[c]).sort((a, b) => a - b); return v[v.length >> 1]; });
  const dist = (k) => Math.hypot(data[k * 4] - key[0], data[k * 4 + 1] - key[1], data[k * 4 + 2] - key[2]);
  const seen = new Uint8Array(w * h); const q = new Int32Array(w * h); let qh = 0; let qt = 0;
  const push = (k) => { if (!seen[k] && dist(k) <= tol + soft) { seen[k] = 1; q[qt++] = k; } };
  for (let x = 0; x < w; x += 1) { push(x); push((h - 1) * w + x); }
  for (let y = 0; y < h; y += 1) { push(y * w); push(y * w + w - 1); }
  while (qh < qt) {
    const k = q[qh++]; const x = k % w; const y = (k - x) / w;
    const dd = dist(k);
    data[k * 4 + 3] = dd <= tol ? 0 : Math.round(data[k * 4 + 3] * ((dd - tol) / soft));
    if (x > 0) push(k - 1); if (x < w - 1) push(k + 1); if (y > 0) push(k - w); if (y < h - 1) push(k + w);
  }
  return { key, cleared: qt };
}
export async function keyOutBackground(bytes, mime, tol = 40) {
  const img = await decodeImage(bytes, mime);
  const [w, h] = fitSize(img.width, img.height);
  const c = canvasOf(w, h); const x = c.getContext('2d');
  x.drawImage(img, 0, 0, w, h);
  const d = x.getImageData(0, 0, w, h);
  const r = keyOut(d.data, w, h, tol);
  x.putImageData(d, 0, 0);
  return { bytes: await toPng(c), w, h, cleared: r.cleared };
}
