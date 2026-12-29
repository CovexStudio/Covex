import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { useDagPaused } from '../lib/dagLive.js';
import { setEaterSpot } from '../lib/eaterSpot.js';
import { EATER_BASE_PX, eaterSizeAfterEats } from '../lib/eaterSize.js';

/**
 * Desktop Kaspa lockup over the live BlockDAG, and only on the main page.
 * Mouth faces right and chomps. It shows as soon as the main page opens and holds a small spot just above and right of center. Fiat marks fly
 * into the mouth and are eaten. Each coin makes the lockup a little larger.
 * Only fiat is eaten ; the DAG blocks are left alone. It sits under the page. It and the marks
 * leave as soon as the visitor scrolls. Phones never get it, including landscape.
 */

// only fiat is eaten, drawn as crisp vector coins (no DAG blocks).
const FIAT = [
  { glyph: '$', tone: 'dollar', body: '#e10600', deep: '#7d0a0d', hi: '#ff5a4e' },
  { glyph: '€', tone: 'euro', body: '#d30f12', deep: '#6e0d11', hi: '#ff5b55' },
  { glyph: '£', tone: 'pound', body: '#c90b12', deep: '#640a0e', hi: '#f8524c' },
  { glyph: '¥', tone: 'yen', body: '#ef1a16', deep: '#8a1012', hi: '#ff6a58' },
];

const FIAT_STARTS = [
  { x: 230, y: -78, arc: 26 },
  { x: 260, y: 8, arc: -18 },
  { x: 200, y: 86, arc: 20 },
  { x: 300, y: -24, arc: -28 },
  { x: 220, y: 46, arc: 14 },
];

const FIAT_MS = 1380;
const FIAT_GAP_MS = 720;
const MAX_FIAT = 3;

const BASE_PX = EATER_BASE_PX;
const TOP_CLEAR = 96;
const EDGE = 20;
const SPEED_PX = 12;
const LEASH = 28;

// 2026-11-23: the eater never touches the hero text. The
// headline and lede push its left bound, the community hook caps its bottom.
const TEXT_GAP = 28;
let textCache = { at: 0, right: 0, ctaTop: Infinity, ctaLeft: Infinity };
function heroText() {
  const now = Date.now();
  if (now - textCache.at < 400) return textCache;
  let right = 0;
  for (const el of document.querySelectorAll('.covex-first-screen h1, .covex-first-screen .lede')) {
    const r = el.getBoundingClientRect();
    if (r.width && r.bottom > 0) right = Math.max(right, r.right);
  }
  let ctaTop = Infinity; let ctaLeft = Infinity;
  const cta = document.querySelector('.covex-community-cta');
  if (cta) { const r = cta.getBoundingClientRect(); if (r.width) { ctaTop = r.top; ctaLeft = r.left; } }
  textCache = { at: now, right, ctaTop, ctaLeft };
  return textCache;
}

function boundsFor(size) {
  const half = size / 2;
  const text = heroText();
  const edgeMaxX = window.innerWidth - half - EDGE;
  const minX = Math.min(Math.max(half + EDGE, text.right + half + TEXT_GAP), Math.max(half + EDGE, edgeMaxX));
  const maxX = Math.max(minX + 8, edgeMaxX);
  const minY = half + TOP_CLEAR;
  let maxY = window.innerHeight - half - EDGE;
  if (Number.isFinite(text.ctaTop) && text.ctaLeft < maxX + half) maxY = Math.min(maxY, text.ctaTop - half - TEXT_GAP);
  maxY = Math.max(minY + 8, maxY);
  return { minX, maxX, minY, maxY };
}

function clampPos(pos, size) {
  const b = boundsFor(size);
  return {
    x: Math.min(b.maxX, Math.max(b.minX, pos.x)),
    y: Math.min(b.maxY, Math.max(b.minY, pos.y)),
  };
}

function place(el, pos) {
  el.style.transform = `translate3d(${pos.x}px, ${pos.y}px, 0) translate(-50%, -50%)`;
}

function homeSpot(size) {
  // A new viewport can reflow the headline before the drift cache expires.
  textCache.at = -Infinity;
  return clampPos({
    x: window.innerWidth * 0.58,
    y: window.innerHeight * 0.40,
  }, size);
}

function driftTarget(size, anchor) {
  const angle = Math.random() * Math.PI * 2;
  const dist = 12 + Math.random() * (LEASH - 12);
  return clampPos({
    x: anchor.x + Math.cos(angle) * dist,
    y: anchor.y + Math.sin(angle) * dist,
  }, size);
}

function mouthLocal(size) {
  return { x: size * 0.36, y: 0 };
}

function fiatPose(coin, now, mouth) {
  const t = Math.min(1, Math.max(0, (now - coin.born) / FIAT_MS));
  const e = t * t * (3 - 2 * t);
  const bite = t * t;
  const x = coin.fromX + (mouth.x - coin.fromX) * e;
  const y = coin.fromY + (mouth.y - coin.fromY) * e + Math.sin(Math.PI * t) * coin.arc * (1 - t);
  const scale = 1 - 0.82 * bite;
  const opacity = t > 0.92 ? 1 - (t - 0.92) / 0.08 : 1;
  return { x, y, scale, opacity, done: t >= 1 };
}

// Crisp vector fiat coin: plain rim, one inner ring and a large glyph.
function FiatCoin({ coin }) {
  const gid = `kaspa-fiat-g-${coin.tone}`;
  return (
    <svg className="kaspa-fiat-face" viewBox="0 0 200 200" aria-hidden="true">
      <defs>
        {/* clean coins, no light spot, dotted rim or gloss bubble */}
        <radialGradient id={gid} cx="50%" cy="50%" r="50%">
          <stop offset="0.6" stopColor={coin.body} />
          <stop offset="1" stopColor={coin.deep} />
        </radialGradient>
      </defs>
      <circle cx="100" cy="100" r="98" fill={coin.deep} />
      <circle cx="100" cy="100" r="86" fill={`url(#${gid})`} />
      <circle cx="100" cy="100" r="76" fill="none" stroke="#fff1ec" strokeOpacity="0.28" strokeWidth="2.5" />
      <text
        x="100"
        y="134"
        textAnchor="middle"
        fill="#ffffff"
        stroke="#4a0709"
        strokeWidth="5"
        strokeLinejoin="round"
        paintOrder="stroke fill"
        fontFamily="Inter, system-ui, Segoe UI, Arial, sans-serif"
        fontSize="104"
        fontWeight="800"
      >
        {coin.glyph}
      </text>
    </svg>
  );
}

// the Kaspa lockup as vector shapes, sharp at any pixel ratio. The disc
// colour and the K outline are traced from the earlier 259 px kaspa-disc.png and
// 101 x 144 kaspa-k.png, so the look does not change, only the sharpness.
const K_POINTS = '89.9,0 64,5.2 70.5,55 16.5,14 0,32 47,71.4 0,109 15.4,130.9 70.6,88.9 64,139.5 90.9,142.5 100.9,68';
function KaspaDisc() {
  return (
    <svg className="kaspa-disc" viewBox="0 0 259 258" aria-hidden="true" shapeRendering="geometricPrecision">
      <circle cx="129" cy="128" r="126" fill="#6fc7ba" />
    </svg>
  );
}
function KaspaK() {
  return (
    <svg className="kaspa-k" viewBox="0 0 101 144" aria-hidden="true" shapeRendering="geometricPrecision">
      <polygon points={K_POINTS} fill="#0a0a0a" strokeLinejoin="round" />
    </svg>
  );
}

function motionReduce() {
  try {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches === true;
  } catch {
    return false;
  }
}

function desktopNow() {
  try {
    const wide = window.matchMedia('(min-width: 768px)').matches === true;
    const fine = window.matchMedia('(hover: hover) and (pointer: fine)').matches === true;
    return wide && fine;
  } catch {
    return false;
  }
}

function hookOffscreen() {
  if (window.scrollY > 120) return true;
  const node = document.getElementById('explorer-results');
  if (!node) return false;
  return node.getBoundingClientRect().top < window.innerHeight * 0.72;
}

function publish(pos, size, visible) {
  setEaterSpot({ x: pos.x, y: pos.y, size, visible });
}

export default function KaspaDagEater() {
  const { pathname } = useLocation();
  const paused = useDagPaused();
  const onHome = pathname === '/' || pathname === '';
  const rootRef = useRef(null);
  const sizeRef = useRef(BASE_PX);
  const eatenCountRef = useRef(0);
  const posRef = useRef({ x: 0, y: 0 });
  const targetRef = useRef(null);
  const anchorRef = useRef(null);
  const headRef = useRef({ x: 1, y: 0 });
  const fiatRefs = useRef(new Map());
  const fiatSeq = useRef(0);
  const nextFiatAt = useRef(0);
  const [fiat, setFiat] = useState([]);
  const [size, setSize] = useState(BASE_PX);
  const [eatenCount, setEatenCount] = useState(0);
  const [desktop, setDesktop] = useState(() => (typeof window === 'undefined' ? false : desktopNow()));
  const [showHero, setShowHero] = useState(true);
  const active = onHome && desktop && showHero;

  // The Home route owns this component. Leaving it unmounts the entire
  // animation, so a return gets fresh state without resetting a live render.
  useEffect(() => {
    if (!onHome) return undefined;
    let frame = 0;
    const update = () => {
      frame = 0;
      setShowHero(!hookOffscreen());
    };
    const onScroll = () => {
      if (frame) return;
      frame = window.requestAnimationFrame(update);
    };
    update();
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onScroll);
    window.addEventListener('load', onScroll);
    const settle = [250, 800, 1600, 3000, 5000].map((ms) => window.setTimeout(onScroll, ms));
    let ro = null;
    if (typeof ResizeObserver === 'function') {
      ro = new ResizeObserver(onScroll);
      ro.observe(document.body);
    }
    return () => {
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', onScroll);
      window.removeEventListener('load', onScroll);
      settle.forEach((id) => window.clearTimeout(id));
      if (ro) ro.disconnect();
      if (frame) window.cancelAnimationFrame(frame);
    };
  }, [onHome]);

  useEffect(() => {
    const sync = () => setDesktop(desktopNow());
    sync();
    const mql = window.matchMedia('(min-width: 768px)');
    const onChange = () => sync();
    if (typeof mql.addEventListener === 'function') mql.addEventListener('change', onChange);
    else if (typeof mql.addListener === 'function') mql.addListener(onChange);
    return () => {
      if (typeof mql.removeEventListener === 'function') mql.removeEventListener('change', onChange);
      else if (typeof mql.removeListener === 'function') mql.removeListener(onChange);
    };
  }, []);

  useLayoutEffect(() => {
    if (!active) {
      publish({ x: 0, y: 0 }, sizeRef.current, false);
      return undefined;
    }
    const position = () => {
      const start = homeSpot(sizeRef.current);
      anchorRef.current = start;
      posRef.current = start;
      targetRef.current = start;
      if (rootRef.current) place(rootRef.current, start);
      publish(start, sizeRef.current, true);
    };
    // A desktop resize need not change the breakpoint or the pause state.
    // Reposition independently of the animation so a held disc stays still.
    position();
    window.addEventListener('resize', position);
    // The responsive root font can settle after the viewport resize event.
    // Observe the text boxes, never the moving ornament itself.
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(position) : null;
    if (observer) {
      for (const node of document.querySelectorAll('.covex-first-screen h1, .covex-first-screen .lede, .covex-community-cta')) {
        observer.observe(node);
      }
    }
    return () => {
      window.removeEventListener('resize', position);
      observer?.disconnect();
    };
  }, [active, pathname]);

  useEffect(() => {
    if (!active) {
      publish({ x: 0, y: 0 }, sizeRef.current, false);
      return undefined;
    }
    if (paused || motionReduce()) return undefined;
    let last = performance.now();
    let raf = 0;
    let flying = [];
    const tick = (now) => {
      const dt = Math.min(0.034, Math.max(0, (now - last) / 1000));
      last = now;
      const el = rootRef.current;
      const nextSize = sizeRef.current;
      let pos = posRef.current;
      const anchor = anchorRef.current || pos;

      let target = targetRef.current;
      if (!target || Math.hypot(target.x - pos.x, target.y - pos.y) < 6) {
        target = driftTarget(nextSize, anchor);
      }
      targetRef.current = target;
      const aimX = target.x - pos.x;
      const aimY = target.y - pos.y;
      const aim = Math.hypot(aimX, aimY) || 1;
      const head = headRef.current;
      head.x = 1;
      head.y = 0;
      const step = Math.min(aim, SPEED_PX * dt);
      const next = clampPos({
        x: pos.x + (aimX / aim) * step,
        y: pos.y + (aimY / aim) * step,
      }, nextSize);
      const fromHome = Math.hypot(next.x - anchor.x, next.y - anchor.y);
      pos = fromHome <= LEASH + 1 ? next : clampPos({
        x: anchor.x + ((next.x - anchor.x) / fromHome) * LEASH,
        y: anchor.y + ((next.y - anchor.y) / fromHome) * LEASH,
      }, nextSize);

      const mouth = mouthLocal(nextSize);
      if (now >= nextFiatAt.current && flying.length < MAX_FIAT) {
        const kind = FIAT[fiatSeq.current % FIAT.length];
        const start = FIAT_STARTS[fiatSeq.current % FIAT_STARTS.length];
        fiatSeq.current += 1;
        const id = fiatSeq.current;
        flying = [...flying, {
          id,
          glyph: kind.glyph,
          tone: kind.tone,
          hot: kind.hot,
          body: kind.body,
          deep: kind.deep,
          born: now,
          fromX: start.x,
          fromY: start.y,
          arc: start.arc,
        }];
        nextFiatAt.current = now + FIAT_GAP_MS;
        setFiat(flying.map(({ id: fid, glyph, tone, hot, body, deep }) => ({ id: fid, glyph, tone, hot, body, deep })));
      }

      const still = [];
      let swallowed = 0;
      for (const coin of flying) {
        const pose = fiatPose(coin, now, mouth);
        const node = fiatRefs.current.get(coin.id);
        if (node) {
          node.style.transform = `translate3d(${pose.x}px, ${pose.y}px, 0) translate(-50%, -50%) scale(${pose.scale})`;
          node.style.opacity = String(pose.opacity);
        }
        if (!pose.done) still.push(coin);
        else swallowed += 1;
      }
      if (swallowed) {
        flying = still;
        eatenCountRef.current += swallowed;
        sizeRef.current = eaterSizeAfterEats(eatenCountRef.current);
        setEatenCount(eatenCountRef.current);
        setSize(sizeRef.current);
        setFiat(flying.map(({ id, glyph, tone, hot, body, deep }) => ({ id, glyph, tone, hot, body, deep })));
      } else {
        flying = still;
      }

      posRef.current = pos;
      if (el) place(el, pos);
      raf = window.requestAnimationFrame(tick);
    };
    raf = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(raf);
  }, [active, paused, pathname]);

  useLayoutEffect(() => {
    const el = rootRef.current;
    if (!el || !posRef.current.x) return;
    place(el, posRef.current);
    el.style.width = `${sizeRef.current}px`;
    el.style.height = `${sizeRef.current}px`;
  }, [size]);

  useEffect(() => () => publish({ x: 0, y: 0 }, BASE_PX, false), []);

  if (!active) return null;

  return (
    <div
      ref={rootRef}
      data-testid="kaspa-eater"
      data-eater-covered="false"
      data-eater-size={size}
      data-eaten-count={eatenCount}
      data-dag-paused={paused ? '1' : '0'}
      data-mouth="right"
      aria-hidden="true"
      className="kaspa-eater pointer-events-none hidden md:block"
      style={{
        width: `${size}px`,
        height: `${size}px`,
      }}
    >
      {fiat.map((coin) => (
        <span
          key={coin.id}
          ref={(node) => {
            if (node) fiatRefs.current.set(coin.id, node);
            else fiatRefs.current.delete(coin.id);
          }}
          className={`kaspa-fiat kaspa-fiat-${coin.tone}`}
          data-fiat={coin.glyph}
          aria-hidden="true"
        >
          <FiatCoin coin={coin} />
        </span>
      ))}
      <div className="kaspa-lockup kaspa-eater-chomp" data-testid="kaspa-lockup"
        style={{ animationPlayState: paused ? 'paused' : 'running' }}>
        <KaspaDisc />
        <span className="kaspa-k-stage">
          <span className="kaspa-k-upright">
            <KaspaK />
          </span>
        </span>
      </div>
    </div>
  );
}
