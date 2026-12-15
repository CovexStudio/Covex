import { useState, useEffect, useLayoutEffect, useRef, useCallback } from 'react';
import { useTheme } from './useTheme';
import { useDagPaused } from '../lib/dagLive.js';
import { getDagMoving, setDagMoving } from '../lib/dagMoving.js';
import { sampleLiveMotion } from '../lib/kgiBlocks.js';
import { probeDagRelay, watchAndGuardDagFrame } from '../lib/dagRelayHealth.js';

/**
 * The page backdrop: the live Kaspa DAG view, relayed through this origin, with a first-party
 * BlockDAG drawing underneath it and in its place when the frame has failed.
 *
 * ON BY DEFAULT, AND SERVED BY THIS SITE (owner decision, 2026-09-08)
 * ------------------------------------------------------------------
 * The frame used to point straight at the visualizer's own host, so every page view told that
 * party the visitor's address and which page they were on. It now points at a PATH on this
 * origin: the edge proxies the visualizer's page, its assets and its data API, and rewrites the
 * one host the bundle has baked into it (deploy/dag-relay.mjs is the shared description; the
 * two nginx configs carry the same substitutions). So the backdrop is back on every page, it
 * looks exactly as it did, and a visitor's browser contacts nobody but this site.
 *
 * WHAT THE RELAY DOES NOT DO. It does not remove a party, it moves who talks to whom. The
 * upstream sees this server instead of the visitor, and THIS SITE sees the requests instead,
 * as ordinary requests to its own origin. The relayed code is also served from this origin, so
 * the frame runs with this origin's privileges (it keeps allow-same-origin because it needs
 * its own assets under our policy). That is bounded by what this origin stores, which is
 * display preferences: the hosted wallet is deliberately not served here. lib/dagLive.js
 * only remembers whether the backdrop animation is paused. Pausing freezes the frame in
 * place and holds its animation frames. Play continues that same frame on the next tick.
 * It does not disconnect the wallet, the indexer, or this relay, and it does not reload
 * the graph. Theme-change and long-running reconnects stay double-buffered.
 *
 * RELIABILITY / FLICKER FIX
 * -------------------------
 * The external WebGL visualizer pauses its render loop when the tab is
 * backgrounded and can drop its feed / lose the GL context after long runtime,
 * leaving a blank frame that never recovers on its own (the iframe `onLoad` is
 * one-shot). The previous implementation reconnected by remounting the VISIBLE
 * iframe, which blanked the whole backdrop for a beat on every reconnect and on
 * every periodic 4-minute refresh - the visible "flicker / disconnect / vanish".
 *
 * Reconnects are now DOUBLE-BUFFERED. A reconnect pushes a NEW iframe layer that
 * loads underneath/over the still-visible one; we only cross-fade to it once it
 * has actually painted (its `onLoad` fires). The previous frame is pruned a fade
 * later. So the backdrop is never blank during a reconnect or a theme switch -
 * the last good frame (or the themed gradient placeholder) always covers the gap.
 *
 * The live external feed is preserved (sandboxed to contain its Pixi/console
 * noise); only the reconnect mechanics changed.
 */
const REFRESH_MS = 12 * 60 * 1000;  // seamless periodic reconnect during prolonged visible use
const HIDDEN_RECONNECT_MS = 8_000;  // only reconnect if the tab was hidden longer than this
const LOAD_TIMEOUT_MS = 14_000;     // a pending layer that never paints is dropped (the old one stays)
const MAX_RETRIES = 2;              // bound rapid retries when the service is down
const FADE_MS = 700;                // cross-fade duration; also the prune delay
// Render the live DAG ~5% smaller (display the same frame at 0.95) so a touch
// more of the BlockDAG - more blocks - is visible through the viewport. Scaling
// the displayed frame (not the iframe container) keeps the external visualizer
// rendering the same node count; we just see a little more of it.
const DAG_SCALE = 0.95;

// A PATH, never a host: the frame is served by this origin and relayed at the edge. The two
// mount points live in deploy/dag-relay.mjs, and src/__tests__/dagRelay.test.js asserts these
// two strings still agree with it and with both nginx configs.
const SRC = {
  dark: '/dag/?theme=dark',
  light: '/dag/?theme=light',
};

/** Start fetching the live visualizer shell and API as soon as this module loads,
 *  so the iframe can paint sooner once it mounts. Safe to call more than once. */
function warmupLiveDag() {
  if (typeof window === 'undefined' || warmupLiveDag.done) return;
  warmupLiveDag.done = true;
  const add = (href, asType) => {
    try {
      const link = document.createElement('link');
      link.rel = 'preload';
      link.href = href;
      if (asType) link.as = asType;
      document.head.appendChild(link);
    } catch {
      /* a missed preload only delays the first paint */
    }
  };
  add(SRC.dark, 'document');
  add('/dag-api/appConfig', 'fetch');
}
if (typeof window !== 'undefined') warmupLiveDag();
// Per-theme blend so the DAG strokes sit INTO the page (screen on black, multiply
// on white) rather than floating flat on top - the cohesion the brief asks for.
//
// THE TWO THEMES ARE NOT SYMMETRIC AND MUST NOT BE TUNED TO THE SAME NUMBER.
// `screen` on 05050A can only lift the canvas toward the light text, and at 0.3 it
// tops out around 4d4d4d, so dark-mode copy keeps >= 5:1 no matter where a node
// lands. `multiply` on ecece4 pushes the canvas DOWN toward the dark text, and at
// the 0.34 this shipped with, a node chip dragged the local background to ~cbcbc4
// and a stroke to ~a8a8a3. Text does not get a say in where the DAG draws, so the
// hero lede and every gutter caption were being read against that, not against
// --lm-canvas: measured 3.84:1 for the tertiary ink and 3.69:1 for brand-ink links,
// both AA failures, and invisible to a contrast audit that samples the flat token.
// That is the "bright mode text is not visible" report (owner, 2026-08-18).
//
// 0.13 IS DERIVED, NOT EYEBALLED, AND THE DERIVATION IS WHAT MAKES IT SAFE.
// The frame is a cross-origin iframe, so no test can sample the pixels it paints;
// any number justified by "the chips are only mid-grey" would be grading a guess.
// So the bound is taken at the DARKEST PIXEL THE BLEND CAN PRODUCE, a pure black
// source pixel, where the composite is --lm-canvas * (1 - opacity) = cdcdc6. Every
// ink in the light ramp clears 4.5:1 there (ink-1 11.21, ink-2 6.50, ink-3 4.76,
// brand 5.29, success 4.91, amber 4.65, blue 5.48, red 4.68), so the guarantee holds
// for anything the DAG can ever draw, not for what it happened to draw today.
// 0.15 is where that stops being true; the margin is deliberate.
// src/__tests__/lightCanvasComplement.test.js reads this constant and re-derives the
// whole table, so raising it here without moving the ramp goes red.
// The first-party sketch below is composited with the SAME opacity and blend, so the
// bound covers it too (its strokes are teal on transparent, lighter than the black
// pixel the bound is taken at).
const THEME_OPACITY = { dark: 0.3, light: 0.13 };
const THEME_BLEND = { dark: 'screen', light: 'multiply' };

let _seq = 0;
const makeLayer = (theme) => ({ id: ++_seq, theme, loaded: false });

// The relayed graph paints its own brand badge in the top corner: a circle
// with the Kaspa mark. Covex does not show that mark. The frame is this
// origin, so the badge can be hidden after the document loads. The style
// stays in the frame, and the mark never gets a click target.
const KGI_BRAND_STYLE = 'a:has(svg[viewBox="-4 -4 132 132"]),button:has(svg[viewBox="-4 -4 132 132"]){display:none!important}';
// Zoom pad, tracking disc, and the brand paper. A phone paints the frame at
// full strength, so this chrome would sit on the DAG. Desktop crops it off.
const KGI_CHROME_STYLE = '#kgi-root button,#kgi-root [role="group"],#kgi-root .MuiPaper-root{display:none!important}';

// R4-G8: the visualizer measures its labels with getImageData. A frame that is
// still zero-sized threw IndexSizeError on /pricing, /whitepaper and /atlas.
// Inside this same-origin frame, a zero-sized read returns one blank pixel, a
// failed read is caught, and new 2d contexts ask for willReadFrequently.
export function guardFrameCanvas(win) {
  try {
    if (!win || win.__covexCanvasGuard) return false;
    const Ctx = win.CanvasRenderingContext2D;
    const Canvas = win.HTMLCanvasElement;
    if (!Ctx || !Ctx.prototype || typeof Ctx.prototype.getImageData !== 'function') return false;
    // grokbot3 CC-14 claim gaps: the visualizer also reads from an OffscreenCanvas, which threw
    // the same IndexSizeError (source width is 0) on the Claim pages. Guard that context too.
    const Off = win.OffscreenCanvasRenderingContext2D;
    const OffCanvas = win.OffscreenCanvas;
    const blank = () => {
      try { return new win.ImageData(1, 1); } catch { return { width: 1, height: 1, data: new Uint8ClampedArray(4) }; }
    };
    const read = Ctx.prototype.getImageData;
    Ctx.prototype.getImageData = function guardedGetImageData(sx, sy, sw, sh, ...rest) {
      const c = this && this.canvas;
      if (!(sw > 0 || sw < 0) || !(sh > 0 || sh < 0) || (c && (!c.width || !c.height))) return blank();
      try { return read.call(this, sx, sy, sw, sh, ...rest); } catch { return blank(); }
    };
    if (Off && Off.prototype && typeof Off.prototype.getImageData === 'function') {
      const readOff = Off.prototype.getImageData;
      Off.prototype.getImageData = function guardedOffscreenGetImageData(sx, sy, sw, sh, ...rest) {
        const c = this && this.canvas;
        if (!(sw > 0 || sw < 0) || !(sh > 0 || sh < 0) || (c && (!c.width || !c.height))) return blank();
        try { return readOff.call(this, sx, sy, sw, sh, ...rest); } catch { return blank(); }
      };
    }
    if (OffCanvas && OffCanvas.prototype && typeof OffCanvas.prototype.getContext === 'function') {
      const getOff = OffCanvas.prototype.getContext;
      OffCanvas.prototype.getContext = function guardedOffscreenGetContext(type, opts, ...rest) {
        if (type === '2d') return getOff.call(this, type, { willReadFrequently: true, ...(opts || {}) }, ...rest);
        return getOff.call(this, type, opts, ...rest);
      };
    }
    if (Canvas && Canvas.prototype && typeof Canvas.prototype.getContext === 'function') {
      const get = Canvas.prototype.getContext;
      Canvas.prototype.getContext = function guardedGetContext(type, opts, ...rest) {
        if (type === '2d') return get.call(this, type, { willReadFrequently: true, ...(opts || {}) }, ...rest);
        return get.call(this, type, opts, ...rest);
      };
    }
    win.__covexCanvasGuard = true;
    return true;
  } catch {
    return false;
  }
}

function hideUpstreamBrand(iframe) {
  try {
    const doc = iframe && iframe.contentDocument;
    if (!doc) return;
    guardFrameCanvas(iframe.contentWindow);
    if (!doc.getElementById('covex-hide-kgi-logo')) {
      const style = doc.createElement('style');
      style.id = 'covex-hide-kgi-logo';
      style.textContent = KGI_BRAND_STYLE + KGI_CHROME_STYLE;
      (doc.head || doc.documentElement).appendChild(style);
    }
    armDagReadoutHide(iframe);
  } catch {
    /* A frame that is not this origin cannot be restyled. The sketch stays. */
  }
}

// The visualizer draws the current DAA score as a comma-grouped number under
// the blocks. On a phone that number lands in the empty background. The height
// row lives on the timeline container. Hiding that container leaves the blocks
// and the edges. A wide frame already fades the number away, so it stays.
function hideMobileDagReadout(doc) {
  if (!doc || !doc.documentElement) return false;
  if (doc.documentElement.clientWidth >= 1400) return true;
  const canvas = doc.querySelector('canvas');
  if (!canvas) return false;
  const key = Object.keys(canvas).find((name) => name.indexOf('reactFiber') !== -1);
  if (!key) return false;
  let fiber = canvas[key];
  let guard = 0;
  while (fiber && guard < 40) {
    guard += 1;
    const props = fiber.memoizedProps;
    const box = props && props.dag && props.dag.timelineContainer && props.dag.timelineContainer.heightContainer;
    if (box) {
      box.visible = false;
      box.renderable = false;
      return true;
    }
    fiber = fiber.return;
  }
  return false;
}

function armDagReadoutHide(iframe) {
  if (!iframe || iframe.dataset.covexReadout === '1') return;
  iframe.dataset.covexReadout = '1';
  let left = 24;
  const timer = window.setInterval(() => {
    left -= 1;
    let done = false;
    try { done = hideMobileDagReadout(iframe.contentDocument); } catch { done = false; }
    if (done || left <= 0) window.clearInterval(timer);
  }, 400);
}

// The visualizer clears its canvas to #2b2b2b. CSS cannot reach that pixel.
// Same-origin frames can retint a near-grey clear to black. Graph colours stay.
const DAG_BLACK_STYLE = 'html,body,.full-view-wrapper,#kgi-root,canvas{background:#000!important}';

function forceDagBlack(iframe) {
  try {
    const doc = iframe && iframe.contentDocument;
    const win = iframe && iframe.contentWindow;
    if (!doc || !win) return;
    if (!doc.getElementById('covex-dag-black')) {
      const style = doc.createElement('style');
      style.id = 'covex-dag-black';
      style.textContent = DAG_BLACK_STYLE;
      (doc.head || doc.documentElement).appendChild(style);
    }
    // Wrap the prototype. Do not patch getContext and do not call it: a thrown
    // or early getContext makes the visualizer fall back to a grey 2d fill.
    const wrapProto = (Ctor) => {
      if (!Ctor || !Ctor.prototype || typeof Ctor.prototype.clearColor !== 'function') return;
      if (Ctor.prototype.clearColor.__covex) return;
      const orig = Ctor.prototype.clearColor;
      const wrapped = function covexClear(r, g, b, a) {
        const nearGrey = r < 0.3 && g < 0.3 && b < 0.3
          && Math.abs(r - g) < 0.05 && Math.abs(g - b) < 0.05;
        if (nearGrey) return orig.call(this, 0, 0, 0, a);
        return orig.call(this, r, g, b, a);
      };
      wrapped.__covex = true;
      try { Ctor.prototype.clearColor = wrapped; } catch { /* the grey floor stays if the engine locks the method */ }
    };
    wrapProto(win.WebGLRenderingContext);
    wrapProto(win.WebGL2RenderingContext);
    // The canvas renderer fills the whole view with #2b2b2b. Recolour only that
    // full-frame fill. Block rectangles stay the colours the graph drew.
    const ctx2d = win.CanvasRenderingContext2D && win.CanvasRenderingContext2D.prototype;
    if (ctx2d && typeof ctx2d.fillRect === 'function' && !ctx2d.fillRect.__covex) {
      const origFill = ctx2d.fillRect;
      const wrappedFill = function covexFill(x, y, w, h) {
        const style = String(this.fillStyle || '');
        const grey = /^#(?:2b2b2b|242424|3b3b3b|121212)$/i.test(style)
          || /^rgba?\(\s*43\s*,\s*43\s*,\s*43\b/i.test(style);
        const view = this.canvas;
        const full = view && w >= view.width * 0.9 && h >= view.height * 0.9;
        if (grey && full) {
          const prev = this.fillStyle;
          this.fillStyle = '#000000';
          const drawn = origFill.call(this, x, y, w, h);
          this.fillStyle = prev;
          return drawn;
        }
        return origFill.call(this, x, y, w, h);
      };
      wrappedFill.__covex = true;
      try { ctx2d.fillRect = wrappedFill; } catch { /* the grey floor stays if the engine locks the method */ }
    }
  } catch {
    /* A frame that is not this origin cannot be restyled. The sketch stays. */
  }
}

// The iframe `load` event waits for the visualizer bundle. Removing the frame
// at the blank timeout aborts that bundle, so a slow relay never paints and the
// page stays the black underlay. A document that has reached /dag/ gets longer.
// A canvas means the graph is on screen, which is the paint the fade was waiting for.
function frameIsRelayError(iframe) {
  try {
    const doc = iframe && iframe.contentDocument;
    const text = doc && doc.body ? String(doc.body.innerText || doc.body.textContent || '').slice(0, 400) : '';
    return /error code:\s*\d{3}/i.test(text);
  } catch {
    return false;
  }
}

function frameDocumentArrived(iframe) {
  if (frameIsRelayError(iframe)) return false;
  try {
    const href = iframe && iframe.contentDocument && iframe.contentDocument.location
      ? iframe.contentDocument.location.href
      : '';
    return href.indexOf('/dag/') !== -1;
  } catch {
    return false;
  }
}

function frameHasCanvas(iframe) {
  try {
    const doc = iframe && iframe.contentDocument;
    const canvas = doc && doc.querySelector('canvas');
    return Boolean(canvas && canvas.width > 0 && canvas.height > 0);
  } catch {
    return false;
  }
}

/** Stop Pixi tickers and hold pending animation frames so the last picture stays on screen. */
function eachTicker(win, fn) {
  const pixi = win && win.PIXI;
  if (!pixi || !pixi.Ticker) return;
  if (pixi.Ticker.shared) fn(pixi.Ticker.shared);
  if (pixi.Ticker.system) fn(pixi.Ticker.system);
}

function armRafHold(win) {
  if (win.__covexRafPaused) return;
  if (!win.__covexRafOrig) {
    win.__covexRafOrig = win.requestAnimationFrame.bind(win);
    win.__covexCafOrig = typeof win.cancelAnimationFrame === 'function'
      ? win.cancelAnimationFrame.bind(win)
      : null;
  }
  win.__covexRafNextId = win.__covexRafNextId || 0;
  win.__covexRafQueue = [];
  win.__covexRafPaused = true;
  win.requestAnimationFrame = function heldRaf(cb) {
    win.__covexRafQueue = (win.__covexRafQueue || []).filter((item) => item.cb !== cb);
    const id = (win.__covexRafNextId += 1);
    win.__covexRafQueue.push({ id, cb });
    return id;
  };
  win.cancelAnimationFrame = function heldCaf(id) {
    win.__covexRafQueue = (win.__covexRafQueue || []).filter((item) => item.id !== id);
  };
}

function releaseRafHold(win) {
  const orig = win.__covexRafOrig;
  if (orig) win.requestAnimationFrame = orig;
  if (win.__covexCafOrig) win.cancelAnimationFrame = win.__covexCafOrig;
  const queued = win.__covexRafQueue || [];
  win.__covexRafQueue = [];
  win.__covexRafPaused = false;
  return { orig, queued };
}

function stopTickers(win) {
  eachTicker(win, (ticker) => {
    if (typeof ticker.stop === 'function') ticker.stop();
  });
}

function startTickers(win) {
  const now = (win.performance && typeof win.performance.now === 'function')
    ? win.performance.now()
    : Date.now();
  eachTicker(win, (ticker) => {
    // A long pause must not become one huge time jump on the next tick.
    if ('lastTime' in ticker) ticker.lastTime = now;
    if ('_lastTime' in ticker) ticker._lastTime = now;
    if ('elapsedMS' in ticker) ticker.elapsedMS = 0;
    if (typeof ticker.start === 'function') ticker.start();
  });
}

/** Freeze the visualizer in place. The original requestAnimationFrame is kept so play can start again. */
export function freezeVisualizer(iframe) {
  try {
    const w = iframe && iframe.contentWindow;
    if (!w) return false;
    stopTickers(w);
    armRafHold(w);
    return true;
  } catch {
    return false;
  }
}

/** Resume the same frame on the next animation tick. Does not reload the graph. */
export function unfreezeVisualizer(iframe) {
  try {
    const w = iframe && iframe.contentWindow;
    if (!w) return false;
    const { orig, queued } = releaseRafHold(w);
    startTickers(w);
    if (orig) {
      orig.call(w, (t) => {
        for (const item of queued) {
          try { if (typeof item.cb === 'function') item.cb(t); } catch { /* a visualizer frame */ }
        }
      });
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * The first-party sketch: a BlockDAG laid out deterministically (a seeded generator, so every
 * visitor and every test sees the same picture), blocks in parallel columns, each referencing
 * one to three parents in the column before, and one selected-parent chain drawn brighter. It
 * is an SVG in this document: no request leaves the page for it. Reduced motion is respected by
 * having no motion at all.
 */
function buildSketch() {
  let seed = 0x2f6e2b1;
  const rand = () => {
    // A small LCG; the numbers only need to be stable, not good.
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  const W = 1600;
  const H = 900;
  const COLS = 40;
  const gap = W / (COLS + 1);
  const columns = [];
  for (let c = 0; c < COLS; c += 1) {
    const n = 3 + Math.floor(rand() * 5); // 3..7 blocks per column
    const ys = [];
    for (let i = 0; i < n; i += 1) {
      const band = (H / (n + 1)) * (i + 1);
      ys.push(Math.round(band + (rand() - 0.5) * (H / (n + 1)) * 0.7));
    }
    ys.sort((a, b) => a - b);
    columns.push(ys.map((y) => ({ x: Math.round(gap * (c + 1) + (rand() - 0.5) * 10), y })));
  }
  const selected = columns.map((col) => Math.floor(rand() * col.length));
  const edges = [];
  for (let c = 1; c < COLS; c += 1) {
    columns[c].forEach((node, i) => {
      const prev = columns[c - 1];
      const parents = new Set([Math.floor(rand() * prev.length)]);
      if (rand() < 0.6) parents.add(Math.floor(rand() * prev.length));
      if (rand() < 0.3) parents.add(Math.floor(rand() * prev.length));
      if (i === selected[c]) parents.add(selected[c - 1]);
      parents.forEach((pi) => {
        const p = prev[pi];
        edges.push({ x1: p.x, y1: p.y, x2: node.x, y2: node.y, onChain: i === selected[c] && pi === selected[c - 1] });
      });
    });
  }
  const nodes = [];
  columns.forEach((col, c) => col.forEach((node, i) => nodes.push({ ...node, selected: i === selected[c] })));
  return { W, H, nodes, edges };
}
const SKETCH = buildSketch();

function DagSketch({ theme, shown }) {
  return (
    <svg
      viewBox={`0 0 ${SKETCH.W} ${SKETCH.H}`}
      preserveAspectRatio="xMidYMid slice"
      className="dag-sketch absolute inset-0 w-full h-full"
      style={{
        opacity: shown ? THEME_OPACITY[theme] : 0,
        mixBlendMode: shown ? THEME_BLEND[theme] : 'normal',
        transition: `opacity ${FADE_MS}ms ease`,
      }}
      aria-hidden="true"
      focusable="false"
    >
      <g stroke="#49EACB" fill="none">
        {SKETCH.edges.map((e, k) => (
          <line
            key={k}
            x1={e.x1}
            y1={e.y1}
            x2={e.x2}
            y2={e.y2}
            strokeWidth={e.onChain ? 1.4 : 0.7}
            strokeOpacity={e.onChain ? 0.55 : 0.16}
          />
        ))}
      </g>
      {SKETCH.nodes.map((n, k) => (
        <rect
          key={k}
          x={n.x - 9}
          y={n.y - 6}
          width="18"
          height="12"
          rx="3"
          fill={n.selected ? 'rgba(73,234,203,0.16)' : 'rgba(73,234,203,0.05)'}
          stroke="#49EACB"
          strokeOpacity={n.selected ? 0.7 : 0.3}
          strokeWidth={n.selected ? 1.1 : 0.8}
        />
      ))}
    </svg>
  );
}

const DagBackground = () => {
  useTheme();
  const theme = 'dark';
  const isDark = true;
  // True when this browser paused the backdrop, or when reduced motion asks for no motion.
  // The iframe still mounts. Pausing only freezes its render loop.
  const paused = useDagPaused();
  const pausedRef = useRef(paused);
  useEffect(() => {
    pausedRef.current = paused;
  }, [paused]);
  const frameRef = useRef(null);
  const nodesRef = useRef(new Map());
  // A small stack of iframe layers, newest last. A layer becomes "live" once it
  // paints; the newest live layer for the active theme is the one shown. Older
  // same-theme layers (and opposite-theme layers) fade out and are pruned. The
  // previously-painted frame stays up until the replacement paints -> no blank.
  const [layers, setLayers] = useState(() => [makeLayer(theme)]);
  const retriesRef = useRef(0);
  // The lockup waits for two different live block samples. A loaded iframe is not motion.
  useEffect(() => {
    if (paused || getDagMoving()) return undefined;
    let prev = '';
    const id = window.setInterval(() => {
      const sample = sampleLiveMotion();
      if (sample && prev && sample !== prev) {
        setDagMoving(true);
        window.clearInterval(id);
        return;
      }
      if (sample) prev = sample;
    }, 400);
    return () => window.clearInterval(id);
  }, [paused, layers]);
  useEffect(() => () => { setDagMoving(false); }, []);

  // Mount the live frame on the first client layout, without waiting for the
  // relay preflight. Waiting left the page on a plain field while the same
  // /dag/ document was fetched twice. The iframe starts at opacity 0 and only
  // fades in once its canvas has painted. SSR still starts idle false, so the
  // first HTML has no iframe and no stand-in DAG picture.
  const [idle, setIdle] = useState(false);
  useLayoutEffect(() => {
    warmupLiveDag();
    setIdle(true);
  }, []);
  // Has the live frame FAILED, as opposed to merely not having painted yet? The difference
  // is the whole of this file's first second. The drawn sketch is a fallback for a broken
  // relay, not a curtain to hold up while a working one loads: showing it on every page load
  // meant a visitor saw a fake BlockDAG flash and then get replaced by the real one, which
  // looks like a bug and reads as cheap. Until the retries are genuinely exhausted the
  // backdrop is the page's own flat colour, which is what it looked like before this file
  // grew a placeholder at all.
  const [frameFailed, setFrameFailed] = useState(false);

  // Mount the frame after idle whether motion is on or paused. A paused visit still
  // loads the real DAG once, then freezes it.
  // The frame stays mounted when the tab is hidden. Unmounting it forced a full
  // reload on return, which is why play sat still for so long. Hidden tabs
  // freeze the same way the header button does, then continue in one frame.
  const mountLayers = idle;
  const guardOffRef = useRef(new Map());

  // A quiet health check, started after the iframe has had time to claim /dag/.
  // It must not run first: probeDagRelay fetches the shell with cache: no-store,
  // which would race the visualizer and delay the first paint. A failed check
  // does not draw the sketch; only the watchdog does that, after retries, so a
  // slow relay cannot flash a second DAG picture.
  useEffect(() => {
    if (!mountLayers) return undefined;
    let cancelled = false;
    let timer = 0;
    let attempt = 0;
    const delays = [4000, 8000, 15000, 30000];
    const run = async () => {
      const result = await probeDagRelay({ theme });
      if (cancelled) return;
      if (result.ok) {
        setFrameFailed(false);
        return;
      }
      attempt += 1;
      timer = window.setTimeout(run, delays[Math.min(attempt, delays.length - 1)]);
    };
    timer = window.setTimeout(run, delays[0]);
    return () => {
      cancelled = true;
      if (timer) window.clearTimeout(timer);
    };
  }, [mountLayers, theme]);

  // Mark a layer painted; it becomes (or stays) the newest live layer for its theme.
  const handleLoad = useCallback((id) => {
    retriesRef.current = 0;
    setFrameFailed(false);
    setLayers((prev) => prev.map((l) => (l.id === id ? { ...l, loaded: true } : l)));
    if (pausedRef.current) {
      window.setTimeout(() => {
        if (frameRef.current) freezeVisualizer(frameRef.current);
      }, 800);
    }
  }, []);

  // Push a fresh layer for the CURRENT theme - unless a reconnect is already in
  // flight (the newest same-theme layer hasn't painted yet) so they never pile up.
  const reconnect = useCallback(() => {
    setLayers((prev) => {
      const sameTheme = prev.filter((l) => l.theme === theme);
      const newest = sameTheme[sameTheme.length - 1];
      if (newest && !newest.loaded) return prev; // already reconnecting
      retriesRef.current = 0;
      return [...prev, makeLayer(theme)];
    });
  }, [theme]);

  // Paused: keep the same iframe and freeze its render loop. The picture stays.
  // Play restores requestAnimationFrame and the Pixi tickers on the next frame.
  // It does not push a new layer: a reconnect was why play sat frozen while a
  // second visualizer loaded.
  useEffect(() => {
    if (paused) {
      retriesRef.current = 0;
      const id = window.setTimeout(() => {
        if (frameRef.current) freezeVisualizer(frameRef.current);
      }, 0);
      return () => window.clearTimeout(id);
    }
    const node = frameRef.current;
    if (!node) return undefined;
    let raf = 0;
    raf = window.requestAnimationFrame(() => {
      raf = 0;
      unfreezeVisualizer(node);
    });
    return () => {
      if (raf) window.cancelAnimationFrame(raf);
    };
  }, [paused]);

  // Theme change: make sure a layer exists for the new theme. It cross-fades in
  // when it paints; until then the themed placeholder (below) covers the gap so
  // we never show a stale-theme DAG behind a freshly-switched UI.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- intentional state sync/reset inside this effect (data-fetch loading reset, dependency-change reset, or external-event handler); React Compiler perf advisory, not a render-loop bug; tests cover the behavior
    setLayers((prev) => (prev.some((l) => l.theme === theme) ? prev : [...prev, makeLayer(theme)]));
  }, [theme]);

  // Prune superseded layers a fade after they are superseded: older same-theme
  // live layers (replaced by a newer paint) and opposite-theme layers (once the
  // active theme has painted) fade out, then get removed from the DOM.
  useEffect(() => {
    const newestLoaded = {};
    layers.forEach((l) => { if (l.loaded) newestLoaded[l.theme] = l.id; });
    const stale = layers.filter((l) => {
      if (l.theme !== theme) return Boolean(newestLoaded[theme]); // drop other-theme once current paints
      return l.loaded && newestLoaded[theme] && l.id !== newestLoaded[theme]; // superseded same-theme
    });
    if (stale.length === 0) return undefined;
    const ids = new Set(stale.map((l) => l.id));
    const t = setTimeout(() => {
      setLayers((prev) => prev.filter((l) => !ids.has(l.id)));
    }, FADE_MS + 80);
    return () => clearTimeout(t);
  }, [layers, theme]);

  // Tab hide uses the same freeze as the header button, so return can continue
  // in one frame from the current picture. A reconnect is only for a frame that
  // actually lost its canvas after a long hide, or the periodic refresh while
  // the tab is visible and playing. A user pause keeps the frozen frame.
  useEffect(() => {
    if (!mountLayers) return undefined;
    let hiddenSince = null;
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') {
        hiddenSince = Date.now();
        if (frameRef.current) freezeVisualizer(frameRef.current);
        return;
      }
      const longHide = Boolean(hiddenSince && Date.now() - hiddenSince > HIDDEN_RECONNECT_MS);
      hiddenSince = null;
      if (pausedRef.current) return;
      const node = frameRef.current;
      if (!node || (longHide && !frameHasCanvas(node))) {
        reconnect();
        return;
      }
      unfreezeVisualizer(node);
    };
    document.addEventListener('visibilitychange', onVisibility);
    const interval = setInterval(() => {
      if (pausedRef.current) return;
      if (document.visibilityState === 'visible') reconnect();
    }, REFRESH_MS);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      clearInterval(interval);
    };
  }, [reconnect, mountLayers]);

  // Watchdog: if the newest layer for the active theme never paints, drop it so a
  // dead pending iframe can't sit invisible forever. The last good frame stays up
  // throughout. Retry a bounded number of times only when nothing else is showing;
  // otherwise let the periodic refresh / visibility handler try again later.
  // A document that has already arrived is not dead. Dropping it aborts the
  // visualizer script, and the replacement starts the same wait over.
  useEffect(() => {
    if (!mountLayers || paused) return undefined;
    const sameTheme = layers.filter((l) => l.theme === theme);
    const newest = sameTheme[sameTheme.length - 1];
    if (!newest || newest.loaded) return undefined;
    const started = Date.now();
    const drop = () => {
      setLayers((prev) => {
        const hasOlderLoaded = prev.some((l) => l.theme === theme && l.loaded && l.id !== newest.id);
        let next = prev.filter((l) => l.id !== newest.id);
        if (!hasOlderLoaded && retriesRef.current < MAX_RETRIES) {
          retriesRef.current += 1;
          next = [...next, makeLayer(theme)];
        } else if (!hasOlderLoaded) {
          // Retries exhausted and nothing has ever painted: the relay is down, so the drawn
          // sketch stops being a curtain and becomes the honest fallback it was written to be.
          setFrameFailed(true);
        }
        return next;
      });
    };
    const timer = window.setInterval(() => {
      const node = nodesRef.current.get(newest.id);
      if (node && frameDocumentArrived(node)) {
        hideUpstreamBrand(node);
        if (newest.theme === 'dark') forceDagBlack(node);
      }
      if (node && frameHasCanvas(node)) {
        handleLoad(newest.id);
        window.clearInterval(timer);
        return;
      }
      const limit = node && frameDocumentArrived(node) ? LOAD_TIMEOUT_MS * 3 : LOAD_TIMEOUT_MS;
      if (Date.now() - started >= limit) {
        window.clearInterval(timer);
        drop();
      }
    }, 400);
    return () => window.clearInterval(timer);
    // The iframe now mounts without waiting for the preflight, so this poll
    // starts as soon as a pending layer exists.
  }, [layers, theme, mountLayers, paused, handleLoad]);

  // The single visible frame: the newest painted layer for the active theme.
  let newestLoadedId = null;
  layers.forEach((l) => { if (l.theme === theme && l.loaded) newestLoadedId = l.id; });
  // covexbot 2026-11-23 v4: depth. On a desktop pointer the live DAG drifts a
  // few pixels against the cursor, so the graph reads as a layer behind the page.
  // Off for touch, for reduced motion, and while the DAG is paused.
  const rootRef = useRef(null);
  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return undefined;
    if (!window.matchMedia('(hover: hover) and (pointer: fine)').matches) return undefined;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return undefined;
    if (paused) return undefined;
    let raf = 0;
    const onMove = (event) => {
      if (raf) return;
      raf = window.requestAnimationFrame(() => {
        raf = 0;
        const node = rootRef.current;
        if (!node) return;
        const dx = (event.clientX / window.innerWidth - 0.5) * -14;
        const dy = (event.clientY / window.innerHeight - 0.5) * -10;
        node.style.setProperty('--dag-px', `${dx.toFixed(1)}px`);
        node.style.setProperty('--dag-py', `${dy.toFixed(1)}px`);
      });
    };
    window.addEventListener('pointermove', onMove, { passive: true });
    return () => {
      window.removeEventListener('pointermove', onMove);
      if (raf) window.cancelAnimationFrame(raf);
    };
  }, [paused]);

  const placeholderFull = newestLoadedId == null; // no live frame yet -> themed gradient at full strength

  return (
    <div
      ref={rootRef}
      className={`dag-background fixed inset-0 z-0 pointer-events-none ${isDark ? 'bg-black' : 'bg-[#ecece4]'}`}
      data-dag-paused={paused ? '1' : '0'}
      data-dag-live={paused ? '0' : '1'}
    >
      {/* Themed gradient placeholder - always beneath the iframes, so the backdrop
          is never blank before the first paint, between reconnects, on a theme
          switch, or if the external service is unreachable. */}
      {/* THE GLOW BELONGS TO THE PLACEHOLDER, NOT TO THE DAG. This layer used to keep
          its brand radial at 35% opacity for the whole session, so once the live frame
          painted, a second teal wash sat ON TOP of the node graph: `body` already lays
          down the page's ambient brand light, and this added another one over exactly
          the DAG's box. Two stacked glows is what read as haze on the nodes.
          The layer keeps its real job (never show a blank backdrop before the first
          paint, between reconnects, on a theme switch, or if the frame service is
          unreachable) by keeping the flat canvas fill underneath at all times. The
          radial is only painted while there is genuinely nothing behind it. */}
      <div
        className="absolute inset-0"
        style={{
          transition: `background ${FADE_MS}ms ease`,
          background: isDark ? '#000' : '#ecece4',
        }}
      />

      {/* The first-party sketch is the fallback when the relay has genuinely failed.
          Pausing does not swap this drawing in. It freezes the frame that is already up.
          A normal visit keeps this hidden: a second DAG picture must not flash
          before the live frame paints. */}
      <DagSketch theme={theme} shown={placeholderFull && frameFailed} />

      {mountLayers && layers.map((l) => {
        const shown = l.id === newestLoadedId;
        return (
          <iframe
            key={l.id}
            ref={(node) => {
              const prevOff = guardOffRef.current.get(l.id);
              if (prevOff) {
                prevOff();
                guardOffRef.current.delete(l.id);
              }
              if (node) {
                nodesRef.current.set(l.id, node);
                guardOffRef.current.set(l.id, watchAndGuardDagFrame(node));
                guardFrameCanvas(node.contentWindow);
              } else {
                nodesRef.current.delete(l.id);
              }
              if (shown && node) frameRef.current = node;
            }}
            src={SRC[l.theme]}
            onLoad={(event) => {
              const node = event.currentTarget;
              if (frameIsRelayError(node)) return;
              hideUpstreamBrand(node);
              if (l.theme === 'dark') forceDagBlack(node);
              if (frameHasCanvas(node)) handleLoad(l.id);
            }}
            className={`dag-frame absolute top-1/2 left-1/2 border-0${shown ? ' dag-frame-live' : ''}`}
            style={{
              width: 'calc(125vw / var(--cx-ui-scale, 1))',
              height: 'calc(125vh / var(--cx-ui-scale, 1))',
              opacity: shown ? THEME_OPACITY[l.theme] : 0,
              mixBlendMode: shown ? THEME_BLEND[l.theme] : 'normal',
              transform: `translate(calc(-50% + var(--dag-px, 0px)), calc(-50% + var(--dag-py, 0px))) scale(calc(${DAG_SCALE} * var(--cx-ui-scale, 1)))`,
              transition: `opacity ${FADE_MS}ms ease, transform 1600ms cubic-bezier(0.2, 0.7, 0.2, 1)`,
            }}
            title={`Live Kaspa DAG (${l.theme})`}
            loading="eager"
            /* allow-same-origin is required, not incidental: the frame is served from THIS
               origin now, and the site policy's script-src is 'self', so a sandboxed opaque
               origin could not load the visualizer's own bundle at all. The cost is stated in
               the header of this file. The header pause control does not restate it. */
            sandbox="allow-scripts allow-same-origin"
            aria-hidden="true"
          />
        );
      })}

      {/* Vignette: the focal frame. Each theme fades the DAG to ITS OWN page
          background - dark to black, light to the derived warm canvas (#ecece4,
          the per-channel complement family of #05050A; see --lm-canvas) - so the
          live DAG concentrates in a focal center and dissolves cleanly at the
          edges. Same treatment, theme-correct colour (light must NOT overlay
          black, and must NOT overlay literal white either: a pure-white fade left
          the light backdrop reading as paper rather than as the other end of the
          dark canvas). */}
      <div
        className="absolute inset-0"
        style={{
          background: isDark
            ? 'linear-gradient(to bottom, rgba(0,0,0,0.12) 0%, rgba(0,0,0,0) 36%, rgba(0,0,0,0) 64%, rgba(0,0,0,0.12) 100%), radial-gradient(ellipse at center, rgba(0,0,0,0.08) 0%, rgba(0,0,0,0.18) 100%)'
            : 'radial-gradient(ellipse 120% 108% at 50% 34%, transparent 0%, transparent 8%, #ecece4 46%)',
        }}
      />
    </div>
  );
};

export default DagBackground;
