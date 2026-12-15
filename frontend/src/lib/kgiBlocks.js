// Read live Kaspa Graph Inspector BlockSprites from the same-origin DAG iframe
// and map them into the parent viewport. Eating hides the PIXI node (alpha 0)
// and remembers the block key so KGI reassignment cannot resurrect it.

function isController(v) {
  if (!v || typeof v !== 'object') return false;
  const tc = v.timelineContainer;
  if (!tc || typeof tc !== 'object') return false;
  const map = tc.blockKeysToBlockSprites;
  return Boolean(v.application) && map && typeof map === 'object';
}

function consider(v, out, seen) {
  if (!v || typeof v !== 'object' || seen.has(v)) return;
  seen.add(v);
  if (isController(v)) {
    out.push(v);
    return;
  }
  if (v.current && v.current !== v) consider(v.current, out, seen);
}

function walkFiber(fiber, out, seen, depth) {
  if (!fiber || typeof fiber !== 'object' || depth > 90 || seen.has(fiber)) return;
  seen.add(fiber);
  if (fiber.memoizedProps && typeof fiber.memoizedProps === 'object') {
    try {
      for (const val of Object.values(fiber.memoizedProps)) consider(val, out, seen);
    } catch {
      // props can be a proxy that throws
    }
  }
  let hook = fiber.memoizedState;
  let hops = 0;
  while (hook && hops < 48) {
    consider(hook, out, seen);
    consider(hook.memoizedState, out, seen);
    hook = hook.next;
    hops += 1;
  }
  consider(fiber.stateNode, out, seen);
  walkFiber(fiber.child, out, seen, depth + 1);
  walkFiber(fiber.sibling, out, seen, depth + 1);
}

export function findControllerFromRoot(root) {
  if (!root) return null;
  const seen = new Set();
  const out = [];
  try {
    for (const key of Object.keys(root)) {
      if (!key.startsWith('__react')) continue;
      const node = root[key];
      if (!node || typeof node !== 'object') continue;
      walkFiber(node, out, seen, 0);
      walkFiber(node.current, out, seen, 0);
      walkFiber(node.stateNode, out, seen, 0);
      if (out.length) return out[0];
    }
  } catch {
    return out[0] || null;
  }
  return out[0] || null;
}

export function getDagIframe() {
  if (typeof document === 'undefined') return null;
  const boot = document.getElementById('covex-dag-boot');
  if (boot) {
    try {
      const doc = boot.contentDocument;
      if (doc && doc.querySelector('canvas')) return boot;
    } catch {
      // sandbox or unload
    }
  }
  const nodes = document.querySelectorAll('.dag-background iframe');
  for (let i = nodes.length - 1; i >= 0; i -= 1) {
    const frame = nodes[i];
    try {
      const doc = frame.contentDocument;
      if (doc && doc.querySelector('canvas')) return frame;
    } catch {
      // sandbox or unload
    }
  }
  return boot || null;
}

export function dagDocumentReady(iframe) {
  const frame = iframe || (typeof document !== 'undefined' ? document.getElementById('covex-dag-boot') : null);
  if (!frame) return false;
  try {
    const href = frame.contentWindow && frame.contentWindow.location && frame.contentWindow.location.href;
    const doc = frame.contentDocument;
    return Boolean(doc && href && href.indexOf('/dag/') !== -1);
  } catch {
    return false;
  }
}

function canvasLooksLight(canvas) {
  if (!canvas || canvas.width < 16 || canvas.height < 16) return false;
  try {
    const ctx = canvas.getContext('2d');
    if (!ctx) return false;
    const w = canvas.width;
    const h = canvas.height;
    const pts = [[0.5, 0.5], [0.2, 0.2], [0.8, 0.2], [0.2, 0.8], [0.8, 0.8]];
    let bright = 0;
    for (let i = 0; i < pts.length; i += 1) {
      const p = ctx.getImageData((w * pts[i][0]) | 0, (h * pts[i][1]) | 0, 1, 1).data;
      if ((p[0] + p[1] + p[2]) / 3 > 170) bright += 1;
    }
    return bright >= 2;
  } catch {
    return false;
  }
}

function canvasHasGraphPixels(canvas) {
  if (!canvas || canvas.width < 16 || canvas.height < 16) return false;
  try {
    const ctx = canvas.getContext('2d');
    if (!ctx) return false;
    const w = canvas.width;
    const h = canvas.height;
    const pts = [[0.5, 0.5], [0.38, 0.42], [0.62, 0.42], [0.45, 0.58], [0.55, 0.35]];
    for (let i = 0; i < pts.length; i += 1) {
      const p = ctx.getImageData((w * pts[i][0]) | 0, (h * pts[i][1]) | 0, 1, 1).data;
      const max = p[0] > p[1] ? (p[0] > p[2] ? p[0] : p[2]) : (p[1] > p[2] ? p[1] : p[2]);
      const min = p[0] < p[1] ? (p[0] < p[2] ? p[0] : p[2]) : (p[1] < p[2] ? p[1] : p[2]);
      if (max > 70 && (max - min) > 15) return true;
    }
  } catch {
    return false;
  }
  return false;
}

// True when the live KGI canvas is actually drawing blocks, not when the
// iframe HTML document loaded (about:blank and the KGI shell both fire load).
export function liveDagIsDrawing(iframe) {
  const frame = iframe || getDagIframe() || (typeof document !== 'undefined' ? document.getElementById('covex-dag-boot') : null);
  if (!frame || !dagDocumentReady(frame)) return false;
  try {
    const doc = frame.contentDocument;
    const canvas = doc && doc.querySelector('canvas');
    if (!canvas || canvas.width < 16 || canvas.height < 16) return false;
    if (canvasLooksLight(canvas)) return false;
    let twoD = null;
    try {
      twoD = canvas.getContext('2d');
    } catch {
      twoD = null;
    }
    if (!twoD) return Boolean(sampleLiveMotion());
    return canvasHasGraphPixels(canvas);
  } catch {
    return false;
  }
}

let cachedIframe = null;
let cachedController = null;

function controllerFromIframe(iframe) {
  if (iframe && iframe === cachedIframe && cachedController) return cachedController;
  try {
    const doc = iframe.contentDocument;
    if (!doc) return null;
    const root = doc.getElementById('kgi-root') || doc.querySelector('#root');
    const canvas = doc.querySelector('canvas');
    const found = findControllerFromRoot(root) || findControllerFromRoot(canvas);
    cachedIframe = iframe;
    cachedController = found;
    return found;
  } catch {
    cachedIframe = null;
    cachedController = null;
    return null;
  }
}

// KGI draws a still picture until its tick follows the chain tip.
// setStateTrackHead is the same action as the visualizer's Track DAG tips control.
export function dagTrackingActive(controller) {
  return Boolean(
    controller
    && controller.timelineContainer
    && controller.application
    && controller.currentTickFunction
    && controller.currentTickFunction === controller.trackHead,
  );
}

export function ensureDagTracking(iframe) {
  const frame = iframe || getDagIframe();
  if (!frame || !dagDocumentReady(frame)) return false;
  const controller = controllerFromIframe(frame);
  if (!controller || typeof controller.setStateTrackHead !== 'function') return false;
  if (dagTrackingActive(controller)) return true;
  if (!controller.timelineContainer || !controller.application) return false;
  try {
    controller.setStateTrackHead();
  } catch {
    return false;
  }
  return dagTrackingActive(controller);
}

function spriteXY(sprite) {
  if (!sprite || typeof sprite !== 'object') return null;
  // getGlobalPosition includes the camera. worldTransform on a child can sit
  // still while the stage scrolls, which made the still look permanent.
  try {
    if (typeof sprite.getGlobalPosition === 'function') {
      const p = sprite.getGlobalPosition();
      if (p && Number.isFinite(p.x) && Number.isFinite(p.y)) return { x: p.x, y: p.y };
    }
  } catch {
    // PIXI can throw if the node is destroyed
  }
  const wt = sprite.worldTransform;
  if (wt && Number.isFinite(wt.tx) && Number.isFinite(wt.ty)) return { x: wt.tx, y: wt.ty };
  if (Number.isFinite(sprite.x) && Number.isFinite(sprite.y)) return { x: sprite.x, y: sprite.y };
  return null;
}

// A short signature of a few block positions. Empty until the live frame has
// sprites. Callers compare two signatures to see that the DAG is moving,
// without mapping every sprite into the page.
export function sampleLiveMotion() {
  const iframe = getDagIframe();
  if (!iframe) return '';
  const controller = controllerFromIframe(iframe);
  if (!controller) return '';
  const map = controller.timelineContainer && controller.timelineContainer.blockKeysToBlockSprites;
  const entries = mapEntries(map);
  if (!entries.length) return '';
  const picked = [];
  const step = Math.max(1, Math.floor(entries.length / 6));
  for (let i = 0; i < entries.length && picked.length < 6; i += step) {
    const pair = entries[i];
    const key = pair && pair[0];
    const xy = spriteXY(pair && pair[1]);
    if (!key || !xy) continue;
    picked.push(`${key}:${Math.round(xy.x)},${Math.round(xy.y)}`);
  }
  return picked.join('|');
}

function mapEntries(map) {
  if (!map) return [];
  try {
    if (typeof map.entries === 'function' && typeof map.forEach === 'function') {
      return Array.from(map.entries());
    }
  } catch {
    // fall through
  }
  try {
    return Object.entries(map);
  } catch {
    return [];
  }
}

export function spriteToViewport(iframe, sprite) {
  const xy = spriteXY(sprite);
  if (!xy || !iframe) return null;
  try {
    const doc = iframe.contentDocument;
    const win = iframe.contentWindow;
    if (!doc || !win) return null;
    const canvas = doc.querySelector('canvas');
    const iframeRect = iframe.getBoundingClientRect();
    const iw = win.innerWidth || 1;
    const ih = win.innerHeight || 1;
    const sx = iframeRect.width / iw;
    const sy = iframeRect.height / ih;
    const canvasLeft = canvas ? canvas.offsetLeft : 0;
    const canvasTop = canvas ? canvas.offsetTop : 0;
    const w = Number(sprite.width);
    const h = Number(sprite.height);
    return {
      x: iframeRect.left + (canvasLeft + xy.x) * sx,
      y: iframeRect.top + (canvasTop + xy.y) * sy,
      w: (Number.isFinite(w) && w > 2 ? w : 24) * sx,
      h: (Number.isFinite(h) && h > 2 ? h : 16) * sy,
    };
  } catch {
    return null;
  }
}

function listKgiBlocks(iframe) {
  const controller = controllerFromIframe(iframe);
  if (!controller) return [];
  const map = controller.timelineContainer && controller.timelineContainer.blockKeysToBlockSprites;
  const out = [];
  for (const [key, sprite] of mapEntries(map)) {
    if (!key || !sprite) continue;
    const pos = spriteToViewport(iframe, sprite);
    if (!pos) continue;
    let alpha = 1;
    let visible = true;
    try {
      if (typeof sprite.alpha === 'number') alpha = sprite.alpha;
      if (sprite.visible === false) visible = false;
      if (sprite.worldVisible === false) visible = false;
    } catch {
      // ignore
    }
    out.push({
      key: String(key),
      x: pos.x,
      y: pos.y,
      w: pos.w,
      h: pos.h,
      alpha,
      visible,
      sprite,
      kind: 'kgi',
      iframe,
    });
  }
  return out;
}

function listSketchBlocks() {
  if (typeof document === 'undefined') return [];
  const svg = document.querySelector('.dag-sketch');
  if (!svg) return [];
  try {
    const opacity = Number.parseFloat(window.getComputedStyle(svg).opacity || '0');
    if (opacity < 0.02) return [];
  } catch {
    return [];
  }
  const rects = svg.querySelectorAll('rect');
  const out = [];
  rects.forEach((rect, i) => {
    if (rect.getAttribute('data-eaten') === '1') return;
    const r = rect.getBoundingClientRect();
    if (r.width < 4 || r.height < 4) return;
    out.push({
      key: `sketch-${i}`,
      x: r.left + r.width / 2,
      y: r.top + r.height / 2,
      w: r.width,
      h: r.height,
      alpha: 1,
      visible: true,
      sprite: rect,
      kind: 'sketch',
      iframe: null,
    });
  });
  return out;
}

export function listLiveDagBlocks() {
  const iframe = getDagIframe();
  if (!iframe) return [];
  return listKgiBlocks(iframe);
}

export function listDagBlocks() {
  const live = listLiveDagBlocks();
  if (live.length) return live;
  return listSketchBlocks();
}

function killTweens(block) {
  try {
    const win = block.iframe && block.iframe.contentWindow;
    const gsap = win && (win.gsap || win.TweenMax);
    if (gsap && typeof gsap.killTweensOf === 'function') gsap.killTweensOf(block.sprite);
  } catch {
    // no tween lib
  }
}

export function hideBlock(block) {
  if (!block || !block.sprite) return;
  if (block.kind === 'sketch') {
    try {
      block.sprite.setAttribute('opacity', '0');
      block.sprite.setAttribute('data-eaten', '1');
    } catch {
      // svg gone
    }
    return;
  }
  killTweens(block);
  try {
    block.sprite.alpha = 0;
    block.sprite.visible = false;
    block.sprite.renderable = false;
  } catch {
    // PIXI node torn down
  }
}

export function eatBlock(block, eaten) {
  if (!block || !block.key) return;
  eaten.add(block.key);
  hideBlock(block);
}

export function reapEaten(blocks, eaten) {
  const live = new Set(blocks.map((b) => b.key));
  for (const key of [...eaten]) {
    if (!live.has(key)) eaten.delete(key);
  }
  for (const block of blocks) {
    if (eaten.has(block.key)) hideBlock(block);
  }
}

export { isController };
