// SiteHeroArt.jsx - full-bleed moving covers for the covenant sites (grokbot3, owner t20u, t45u).
// Pure SVG and CSS. Motion stops under prefers-reduced-motion (covenantSite.css).
import { createContext, useContext, useEffect, useState } from 'react';

const Fit = createContext('xMidYMid slice');
const useFit = () => useContext(Fit);

function PriceArt({ ranges }) {
  const pts = [];
  for (let i = 0; i <= 48; i += 1) {
    const x = i * 25;
    const y = 270 - Math.sin((i / 24) * Math.PI * 2) * 70 - Math.sin((i / 8) * Math.PI * 2) * 22;
    pts.push(`${i ? 'L' : 'M'}${x},${y.toFixed(1)}`);
  }
  const d = pts.join(' ');
  return (
    <svg className="cs-art" viewBox="0 0 1200 560" preserveAspectRatio={useFit()} aria-hidden="true">
      <defs>
        <linearGradient id="cs-h-area" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stopColor="var(--cs-accent)" stopOpacity="0.32" /><stop offset="1" stopColor="var(--cs-accent)" stopOpacity="0" /></linearGradient>
      </defs>
      {ranges ? [0, 1, 2, 3].map((i) => <rect key={i} x="0" y={110 + i * 95} width="1200" height="88" className={`cs-art-band cs-art-band-${i}`} />) : null}
      {!ranges ? <line x1="0" x2="1200" y1="250" y2="250" className="cs-art-thresh" /> : null}
      <g className="cs-art-scroll">
        <path d={`${d} L1200,560 L0,560 Z`} fill="url(#cs-h-area)" />
        <path d={d} className="cs-art-price" />
        <path d={d} className="cs-art-price" transform="translate(1200 0)" />
        <path d={`${d} L1200,560 L0,560 Z`} fill="url(#cs-h-area)" transform="translate(1200 0)" />
      </g>
      <circle cx="860" cy="214" r="9" className="cs-art-dot" />
      <circle cx="860" cy="214" r="9" className="cs-art-dot-ping" />
    </svg>
  );
}

function CoinArt() {
  const reel = ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9'];
  const ticks = Array.from({ length: 120 }, (_, i) => i * 3);
  const rings = [250, 232, 214, 196];
  return (
    <svg className="cs-art" viewBox="0 0 1200 560" preserveAspectRatio={useFit()} aria-hidden="true">
      <defs>
        <radialGradient id="cs-coin-face" cx="40%" cy="35%" r="75%"><stop offset="0" stopColor="#FFF4CC" /><stop offset="0.35" stopColor="#E8C36A" /><stop offset="0.8" stopColor="#9C7424" /><stop offset="1" stopColor="#5E4413" /></radialGradient>
        <linearGradient id="cs-coin-shine" x1="0" x2="1"><stop offset="0" stopColor="#fff" stopOpacity="0" /><stop offset="0.5" stopColor="#fff" stopOpacity="0.55" /><stop offset="1" stopColor="#fff" stopOpacity="0" /></linearGradient>
        <clipPath id="cs-coin-clip"><circle cx="0" cy="0" r="262" /></clipPath>
      </defs>
      <g transform="translate(600 290)">
        <circle r="268" className="cs-art-coin-edge" />
        <g className="cs-art-coin-rim">{ticks.map((a) => <line key={a} x1="0" y1="-266" x2="0" y2="-252" transform={`rotate(${a})`} />)}</g>
        <circle r="250" fill="url(#cs-coin-face)" />
        {rings.map((r, i) => <circle key={r} r={r - 20} className="cs-art-coin-ring" style={{ animationDelay: `${i * 0.4}s` }} />)}
        <g className="cs-art-guilloche">{Array.from({ length: 36 }, (_, i) => <ellipse key={i} rx="150" ry="62" transform={`rotate(${i * 5})`} />)}</g>
        <text x="-178" y="44" className="cs-art-mint">$0.0</text>
        <g transform="translate(70 0)">
          <clipPath id="cs-coin-reel"><rect x="-6" y="-80" width="110" height="140" /></clipPath>
          <g clipPath="url(#cs-coin-reel)"><g className="cs-art-reel cs-art-reel-coin">{[...reel, ...reel].map((d, i) => <text key={i} x="0" y={44 + i * 140} className="cs-art-mint">{d}</text>)}</g></g>
        </g>
        <g clipPath="url(#cs-coin-clip)"><rect x="-420" y="-300" width="180" height="600" fill="url(#cs-coin-shine)" className="cs-art-coin-glint" /></g>
      </g>
    </svg>
  );
}

function PoolArt() {
  const candles = [];
  let v = 300;
  for (let i = 0; i < 48; i += 1) {
    const d = Math.sin(i * 0.9) * 26 + Math.cos(i * 0.37) * 18;
    const o = v; const c = v - d; v = c;
    candles.push({ x: i * 25 + 6, o, c, h: Math.min(o, c) - 14 - (i % 3) * 6, l: Math.max(o, c) + 12 + (i % 4) * 5 });
  }
  const row = candles.map((k) => (
    <g key={k.x} className={k.c < k.o ? 'cs-art-up' : 'cs-art-down'}>
      <line x1={k.x + 6} x2={k.x + 6} y1={k.h} y2={k.l} />
      <rect x={k.x} y={Math.min(k.o, k.c)} width="12" height={Math.max(4, Math.abs(k.o - k.c))} rx="2" />
    </g>
  ));
  return (
    <svg className="cs-art" viewBox="0 0 1200 560" preserveAspectRatio={useFit()} aria-hidden="true">
      {[0, 1, 2, 3].map((i) => <rect key={i} x="0" y={110 + i * 95} width="1200" height="88" className={`cs-art-band cs-art-band-${i}`} />)}
      {[0, 1, 2].map((i) => <line key={i} x1="0" x2="1200" y1={198 + i * 95} y2={198 + i * 95} className="cs-art-thresh" />)}
      <g className="cs-art-scroll"><g>{row}</g><g transform="translate(1200 0)">{row}</g></g>
    </svg>
  );
}

function VaultArt() {
  const beat = 'M0 470 H300 l30 -10 l20 30 l30 -120 l35 190 l25 -100 l20 10 H700 l30 -10 l20 30 l30 -120 l35 190 l25 -100 l20 10 H1200';
  return (
    <svg className="cs-art" viewBox="0 0 1200 560" preserveAspectRatio={useFit()} aria-hidden="true">
      <g transform="translate(600 260)">
        <circle r="236" className="cs-art-vault-door" />
        {Array.from({ length: 12 }, (_, i) => <circle key={i} cx="0" cy="-212" r="9" className="cs-art-bolt" transform={`rotate(${i * 30})`} />)}
        <circle r="190" className="cs-art-ring" />
        <circle r="190" className="cs-art-ring-run" pathLength="1" />
        <g className="cs-art-dial">
          <circle r="120" className="cs-art-dial-face" />
          {Array.from({ length: 60 }, (_, i) => <line key={i} x1="0" y1="-118" x2="0" y2={i % 5 ? -108 : -98} transform={`rotate(${i * 6})`} className="cs-art-dial-tick" />)}
          <path d="M0 -92 L10 0 L0 18 L-10 0 Z" className="cs-art-dial-hand" />
        </g>
        <circle r="26" className="cs-art-hub" />
      </g>
      <path d={beat} className="cs-art-beat-bg" />
      <path d={beat} className="cs-art-beat" pathLength="1" />
    </svg>
  );
}

function TicArt() {
  return (
    <svg className="cs-art" viewBox="0 0 1200 560" preserveAspectRatio={useFit()} aria-hidden="true">
      <defs><filter id="cs-sketch"><feTurbulence type="fractalNoise" baseFrequency="0.03" numOctaves="2" seed="3" /><feDisplacementMap in="SourceGraphic" scale="7" /></filter></defs>
      <g transform="translate(450 60)" className="cs-art-tic" filter="url(#cs-sketch)">
        <path d="M100 0v440M200 0v440" className="cs-art-grid" transform="translate(50 0)" />
        <path d="M0 150h450M0 290h450" className="cs-art-grid" />
        <path d="M30 30l80 80M110 30l-80 80" className="cs-art-x cs-art-s1" />
        <circle cx="380" cy="70" r="46" className="cs-art-o cs-art-s2" />
        <path d="M185 180l80 80M265 180l-80 80" className="cs-art-x cs-art-s3" />
        <circle cx="75" cy="370" r="46" className="cs-art-o cs-art-s4" />
        <path d="M340 320l80 80M420 320l-80 80" className="cs-art-x cs-art-s5" />
        <path d="M40 40L410 390" className="cs-art-win cs-art-s6" />
      </g>
    </svg>
  );
}

function C4Art() {
  const cells = [];
  for (let r = 0; r < 6; r += 1) for (let c = 0; c < 7; c += 1) cells.push([r, c]);
  const filled = { '0-3': 1, '0-2': 2, '0-4': 1, '1-3': 2, '0-1': 1, '1-2': 1, '0-5': 2, '1-4': 2, '2-3': 1 };
  return (
    <svg className="cs-art" viewBox="0 0 1200 560" preserveAspectRatio={useFit()} aria-hidden="true">
      <g transform="translate(330 60)">
        {cells.map(([r, c]) => {
          const f = filled[`${r}-${c}`];
          return f ? <circle key={`${r}-${c}`} cx={40 + c * 80} cy={440 - r * 76} r="30" className={`cs-art-disc cs-art-disc-${f}`} /> : null;
        })}
        {[0, 1, 2].map((k) => <circle key={k} cx={40 + (k === 0 ? 4 : k === 1 ? 2 : 5) * 80} cy="-40" r="30" className={`cs-art-disc cs-art-disc-${k === 1 ? 1 : 2} cs-art-fall cs-art-fall-${k}`} />)}
        <path className="cs-art-c4frame" fillRule="evenodd" d={`M-10 0h580v480h-580z ${cells.map(([r, c]) => `M${40 + c * 80 - 30},${440 - r * 76}a30,30 0 1,0 60,0a30,30 0 1,0 -60,0z`).join(' ')}`} />
      </g>
    </svg>
  );
}

function CheckersArt() {
  const sq = [];
  for (let r = 0; r < 8; r += 1) for (let c = 0; c < 8; c += 1) sq.push([r, c]);
  return (
    <svg className="cs-art" viewBox="0 0 1200 560" preserveAspectRatio={useFit()} aria-hidden="true">
      <g transform="translate(600 300) scale(1 0.62) rotate(45) translate(-240 -240)" className="cs-art-ck">
        {sq.map(([r, c]) => <rect key={`${r}-${c}`} x={c * 60} y={r * 60} width="60" height="60" className={(r + c) % 2 ? 'cs-art-sq-d' : 'cs-art-sq-l'} />)}
        <circle cx="150" cy="330" r="22" className="cs-art-pc cs-art-pc-1" />
        <circle cx="270" cy="210" r="22" className="cs-art-pc cs-art-pc-2 cs-art-taken" />
        <circle cx="390" cy="90" r="22" className="cs-art-pc cs-art-pc-2" />
        <circle cx="90" cy="150" r="22" className="cs-art-pc cs-art-pc-2" />
        <circle cx="330" cy="390" r="22" className="cs-art-pc cs-art-pc-1" />
        <circle cx="210" cy="270" r="22" className="cs-art-pc cs-art-pc-1 cs-art-jumper" />
      </g>
    </svg>
  );
}

function PulseArt() {
  const beat = 'M0 300 H300 l30 -10 l20 30 l30 -170 l35 260 l25 -130 l20 20 H700 l30 -10 l20 30 l30 -170 l35 260 l25 -130 l20 20 H1200';
  return (
    <svg className="cs-art" viewBox="0 0 1200 560" preserveAspectRatio={useFit()} aria-hidden="true">
      <circle cx="600" cy="290" r="200" className="cs-art-ring" />
      <circle cx="600" cy="290" r="200" className="cs-art-ring-run" pathLength="1" />
      <path d={beat} className="cs-art-beat-bg" />
      <path d={beat} className="cs-art-beat" pathLength="1" />
    </svg>
  );
}

export default function SiteHeroArt({ kind, fit }) {
  const [wide, setWide] = useState(false);
  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return undefined;
    const m = window.matchMedia('(min-width: 1024px)');
    const on = () => setWide(m.matches);
    on();
    m.addEventListener?.('change', on);
    return () => m.removeEventListener?.('change', on);
  }, []);
  return <Fit.Provider value={fit || (wide ? 'xMidYMid meet' : 'xMidYMid slice')}><Art kind={kind} /></Fit.Provider>;
}

function Art({ kind }) {
  if (kind === 'price_event') return <PriceArt />;
  if (kind === 'pool_event') return <PoolArt />;
  if (kind === 'guess_cent') return <CoinArt />;
  if (kind === 'tic_match') return <TicArt />;
  if (kind === 'connect4') return <C4Art />;
  if (kind === 'checkers') return <CheckersArt />;
  if (kind === 'dead_switch') return <VaultArt />;
  return <PulseArt />;
}
