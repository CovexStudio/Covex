/* eslint-disable react-refresh/only-export-components -- the cover tool ships its pure helpers next to its renderer */
// Coin cover: a page's opening section, drawn from the coin itself.
//
// A creator picks an art form and a layout. The art is plain SVG built from the values the
// page already read for this coin: the named key or secret hash in its redeem bytes, the
// score the coin landed at, the live block score, and the verified amount. Nothing here is
// a stock picture, nothing is fetched, and an empty read draws an empty mark rather than
// an invented number. The Explore card draws the same art from the list row it has.
//
// Nine art forms, any of which a creator may put on any coin:
//   seal    an engraved seal: guilloche bands set by the key bytes, the address on its rim
//   ledger  a block score ruler from the score the coin landed at to the score it opens at
//   rings   growth rings, one ring per step of the age the rule asks for, filled as it ages
//   cipher  the 32 byte hash as a sealed grid of hex cells
//   needle  a moving mark on a higher and lower line
//   digits  a price to the nearest cent, last digit still moving
//   board   a chess board with one piece moving
//   marks   a tic tac toe grid filling in
//   pair    two coins, one waiting for a matching amount
// Four layouts: split, band, column, overlay. Motion is CSS only and stops under
// prefers-reduced-motion.
import { useId } from 'react';
import { readCoinRule } from './coinRule.js';
import { studioFaceStyle } from './studioFaces.js';
import './studioCover.css';

export const COVER_ARTS = Object.freeze(['seal', 'ledger', 'rings', 'cipher', 'needle', 'digits', 'board', 'marks', 'pair']);
export const COVER_LAYOUTS = Object.freeze(['split', 'band', 'column', 'overlay']);

const num = (v) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? n : null; };
const hex = (v) => String(v || '').toLowerCase().replace(/[^0-9a-f]/g, '');
const group = (n) => (n === null ? '' : Math.floor(n).toLocaleString('en-US'));

/** The facts a cover draws, from the page's live read. Pure. */
export function coverFactsFromLive(live = {}) {
  const rule = readCoinRule(live?.redeem_script_hex);
  const lock = Array.isArray(live?.page_locks) ? live.page_locks[0] || {} : {};
  return normalizeCoverFacts({
    shape: rule.shape,
    key: rule.key || '',
    hash: rule.hash || '',
    score: rule.score || null,
    age: rule.age || null,
    tip: live?.tip_daa,
    coinDaa: live?.utxo_daa,
    amount: lock.amount_kas,
    address: lock.address || live?.p2sh_address || '',
    scriptHash: lock.script_hash || '',
    id: lock.covenant_id || live?.covenant_id || '',
  });
}

/** The facts from an Explore list row, which carries no redeem bytes. */
export function coverFactsFromRow(row = {}, tip = null, amount = null) {
  return normalizeCoverFacts({
    shape: 'other',
    tip,
    coinDaa: row?.block_daa_score,
    amount: amount ?? row?.current_balance_kas,
    address: row?.address || '',
    scriptHash: row?.script_hash || '',
    id: row?.tx_id || '',
  });
}

export function normalizeCoverFacts(f = {}) {
  const tip = num(f.tip);
  const coinDaa = num(f.coinDaa);
  const score = num(f.score);
  const age = num(f.age);
  const amount = typeof f.amount === 'number' && Number.isFinite(f.amount) ? f.amount : null;
  const seed = hex(f.key) || hex(f.hash) || hex(f.scriptHash) || hex(f.id);
  const opensAt = score || (age && coinDaa ? coinDaa + age : null);
  const aged = tip && coinDaa ? Math.max(0, tip - coinDaa) : null;
  return {
    shape: f.shape || 'other',
    key: hex(f.key),
    hash: hex(f.hash),
    score,
    age,
    tip,
    coinDaa,
    opensAt,
    aged,
    amount,
    address: String(f.address || ''),
    seed: seed.padEnd(64, '0').slice(0, 64),
  };
}

function bytes(seed) {
  return (seed.match(/../g) || []).map((h) => Number.parseInt(h, 16));
}

/** Progress from landing to opening, 0..1, or null when a read is missing. */
export function coverProgress(f) {
  if (f.opensAt && f.coinDaa && f.tip) {
    const span = f.opensAt - f.coinDaa;
    if (span <= 0) return 1;
    return Math.max(0, Math.min(1, (f.tip - f.coinDaa) / span));
  }
  return null;
}

// ── Seal ──────────────────────────────────────────────────────────────────────
function rosePath(cx, cy, base, amp, petals, phase, steps = 540) {
  let d = '';
  for (let i = 0; i <= steps; i += 1) {
    const t = (i / steps) * Math.PI * 2;
    const r = base + amp * Math.sin(petals * t + phase);
    const x = cx + r * Math.cos(t);
    const y = cy + r * Math.sin(t);
    d += `${i ? 'L' : 'M'}${x.toFixed(2)} ${y.toFixed(2)}`;
  }
  return `${d}Z`;
}

export function sealGeometry(seed) {
  const b = bytes(seed);
  // Two engraved bands, each a braid of one rose curve turned through its own petal.
  return [0, 1].map((i) => ({
    base: i === 0 ? 124 : 150,
    amp: (i === 0 ? 7 : 5) + (b[i * 3] % 4),
    petals: (i === 0 ? 22 : 34) + (b[i * 3 + 1] % 14),
    phase: (b[i * 3 + 2] / 255) * Math.PI * 2,
    copies: 9,
  }));
}

function SealArt({ f, monogram, compact }) {
  const rim = `${f.address ? f.address.toUpperCase() : 'KASPA'}  ONE KEY  `;
  const bands = sealGeometry(f.seed);
  const ticks = Array.from({ length: 120 }, (_, i) => i);
  const rimId = `cvx-seal-rim-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  return (
    <svg className="cvx-cover-svg" viewBox="0 0 400 400" role="img" aria-label="Engraved seal drawn from the named key">
      <defs>
        <path id={rimId} d="M200 200 m-171 0 a171 171 0 1 1 342 0 a171 171 0 1 1 -342 0" />
      </defs>
      <circle cx="200" cy="200" r="194" fill="none" stroke="var(--tok-accent)" strokeOpacity="0.55" strokeWidth="1" />
      <circle cx="200" cy="200" r="186" fill="none" stroke="var(--tok-accent)" strokeOpacity="0.25" strokeWidth="0.6" />
      <g className="cvx-cover-spin-slow">
        {ticks.map((i) => {
          const a = (i / 120) * Math.PI * 2;
          const r1 = 186;
          const r2 = i % 10 === 0 ? 178 : 182;
          return <line key={i} x1={200 + r1 * Math.cos(a)} y1={200 + r1 * Math.sin(a)} x2={200 + r2 * Math.cos(a)} y2={200 + r2 * Math.sin(a)} stroke="var(--tok-accent)" strokeOpacity="0.6" strokeWidth="0.8" />;
        })}
        {!compact ? (
          <text className="cvx-cover-rim" fill="var(--tok-muted)">
            <textPath href={`#${rimId}`} textLength="1060" lengthAdjust="spacingAndGlyphs">{rim}</textPath>
          </text>
        ) : null}
      </g>
      {bands.map((band, i) => (
        <g key={i} className="cvx-cover-grow" style={{ animationDelay: `${i * 0.3}s` }}>
          {Array.from({ length: band.copies }, (_, j) => (
            <path key={j} d={rosePath(200, 200, band.base + (j - (band.copies - 1) / 2) * 0.8, band.amp, band.petals, band.phase + (j / band.copies) * ((Math.PI * 2) / band.petals), 300)} fill="none" stroke="var(--tok-accent)" strokeOpacity={i === 0 ? 0.42 : 0.3} strokeWidth="0.45" />
          ))}
        </g>
      ))}
      <circle cx="200" cy="200" r="139" fill="none" stroke="var(--tok-accent)" strokeOpacity="0.5" strokeWidth="0.6" />
      <circle cx="200" cy="200" r="104" fill="var(--tok-bg)" stroke="var(--tok-accent)" strokeOpacity="0.7" strokeWidth="1.2" />
      <circle cx="200" cy="200" r="96" fill="none" stroke="var(--tok-accent)" strokeOpacity="0.3" strokeWidth="0.6" />
      <text x="200" y="200" textAnchor="middle" dominantBaseline="central" className="cvx-cover-monogram" fill="var(--tok-accent)">{monogram}</text>
      {!compact && f.key ? (
        <text x="200" y="268" textAnchor="middle" className="cvx-cover-micro" fill="var(--tok-muted)">{`${f.key.slice(0, 8)} ${f.key.slice(-8)}`}</text>
      ) : null}
    </svg>
  );
}

// ── Ledger ────────────────────────────────────────────────────────────────────
function LedgerArt({ f, compact }) {
  const p = coverProgress(f);
  const ticks = Array.from({ length: 101 }, (_, i) => i);
  const W = 1000;
  const x0 = 20;
  const x1 = W - 20;
  const at = p === null ? null : x0 + (x1 - x0) * p;
  const left = f.opensAt && f.tip ? Math.max(0, f.opensAt - f.tip) : null;
  return (
    <div className="cvx-cover-ledger" data-compact={compact ? '1' : undefined}>
      <div className="cvx-cover-ledger-head">
        <div>
          <p className="cvx-cover-label">{f.opensAt ? 'Opens at block score' : 'Block score now'}</p>
          <p className="cvx-cover-digits" data-cover-figure>{group(f.opensAt || f.tip)}</p>
        </div>
        {!compact && f.opensAt ? (
          <div className="cvx-cover-ledger-now">
            <p className="cvx-cover-label">Now</p>
            <p className="cvx-cover-digits-sm cvx-cover-pulse">{group(f.tip)}</p>
          </div>
        ) : null}
      </div>
      <svg className="cvx-cover-svg cvx-cover-ruler" viewBox={`0 0 ${W} 120`} preserveAspectRatio="none" role="img" aria-label="Block score ruler from landing to opening">
        {ticks.map((i) => {
          const x = x0 + ((x1 - x0) * i) / 100;
          const major = i % 10 === 0;
          const passed = at !== null && x <= at;
          return <line key={i} x1={x} x2={x} y1={major ? 18 : 38} y2={92} stroke={passed ? 'var(--tok-accent)' : 'var(--tok-muted)'} strokeOpacity={passed ? 0.95 : 0.32} strokeWidth={major ? 2 : 1} vectorEffect="non-scaling-stroke" />;
        })}
        <line x1={x0} x2={x1} y1="92" y2="92" stroke="var(--tok-muted)" strokeOpacity="0.4" strokeWidth="1" vectorEffect="non-scaling-stroke" />
        {at !== null ? (
          <g className="cvx-cover-needle" style={{ transformOrigin: `${at}px 60px` }}>
            <line x1={at} x2={at} y1="4" y2="116" stroke="var(--tok-text)" strokeWidth="2" vectorEffect="non-scaling-stroke" />
          </g>
        ) : null}
      </svg>
      {!compact ? (
        <div className="cvx-cover-ledger-foot">
          <span>{f.coinDaa ? `Landed ${group(f.coinDaa)}` : ''}</span>
          <span>{left === null ? '' : left === 0 ? 'Open' : `${group(left)} blocks to go`}</span>
        </div>
      ) : null}
    </div>
  );
}

// ── Rings ─────────────────────────────────────────────────────────────────────
function ringPath(cx, cy, r, b, i, steps = 220) {
  const w1 = 0.6 + (b[i % 32] % 5) * 0.35;
  const w2 = 0.4 + (b[(i + 7) % 32] % 4) * 0.3;
  const p1 = (b[(i + 3) % 32] / 255) * Math.PI * 2;
  const p2 = (b[(i + 11) % 32] / 255) * Math.PI * 2;
  let d = '';
  for (let s = 0; s <= steps; s += 1) {
    const t = (s / steps) * Math.PI * 2;
    const rr = r + w1 * Math.sin(3 * t + p1) * (r / 60) + w2 * Math.sin(7 * t + p2) * (r / 90);
    d += `${s ? 'L' : 'M'}${(cx + rr * Math.cos(t)).toFixed(2)} ${(cy + rr * 0.94 * Math.sin(t)).toFixed(2)}`;
  }
  return `${d}Z`;
}

export const RING_COUNT = 24;

/** How many of the rings are filled: the aged share of the age the rule asks for. */
export function filledRings(f, count = RING_COUNT) {
  if (f.age && f.aged !== null) return Math.max(0, Math.min(count, Math.floor((f.aged / f.age) * count)));
  if (f.aged !== null) return Math.max(1, Math.min(count, Math.round(Math.log10(f.aged + 10) * 4)));
  return 0;
}

function RingsArt({ f, compact }) {
  const b = bytes(f.seed);
  const filled = filledRings(f);
  const rings = Array.from({ length: RING_COUNT }, (_, i) => i);
  return (
    <svg className="cvx-cover-svg" viewBox="0 0 400 400" role="img" aria-label="Growth rings filled by the coin's age">
      {rings.map((i) => {
        const r = 14 + i * 7.6;
        const on = i < filled;
        return (
          <path
            key={i}
            className={on ? 'cvx-cover-grow' : undefined}
            style={on ? { animationDelay: `${i * 0.06}s` } : undefined}
            d={ringPath(200, 200, r, b, i)}
            fill="none"
            stroke={on ? 'var(--tok-accent)' : 'var(--tok-muted)'}
            strokeOpacity={on ? 0.35 + 0.65 * ((i + 1) / Math.max(1, filled)) : 0.18}
            strokeWidth={on ? (b[i] % 3 === 0 ? 2.2 : 1.2) : 0.7}
            strokeDasharray={on ? undefined : '2 5'}
          />
        );
      })}
      <circle cx="200" cy="200" r="4" fill="var(--tok-accent)" />
      {!compact && f.age ? (
        <text x="200" y="392" textAnchor="middle" className="cvx-cover-micro" fill="var(--tok-muted)">{`${group(Math.min(f.aged || 0, f.age))} of ${group(f.age)} blocks`}</text>
      ) : null}
    </svg>
  );
}

// ── Cipher ────────────────────────────────────────────────────────────────────
function CipherArt({ f, compact }) {
  const chars = (f.hash || f.seed).slice(0, 64).split('');
  const b = bytes(f.seed);
  return (
    <svg className="cvx-cover-svg" viewBox="0 0 400 400" role="img" aria-label="The secret's hash as a sealed grid">
      {chars.map((ch, i) => {
        const col = i % 8;
        const row = Math.floor(i / 8);
        const x = 8 + col * 48;
        const y = 8 + row * 48;
        const v = Number.parseInt(ch, 16);
        return (
          <g key={i} className="cvx-cover-cell" style={{ animationDelay: `${(b[i % 32] % 40) / 10}s` }}>
            <rect x={x} y={y} width="44" height="44" fill="none" stroke="var(--tok-accent)" strokeOpacity={0.18 + (v / 15) * 0.5} strokeWidth="0.8" />
            {[0, 1, 2, 3].map((bit) => ((v >> bit) & 1 ? <rect key={bit} x={x + 5 + bit * 9} y={y + 33} width="6" height="5" fill="var(--tok-accent)" fillOpacity="0.55" /> : null))}
            {!compact ? <text x={x + 22} y={y + 21} textAnchor="middle" dominantBaseline="central" className="cvx-cover-cipher-char" fill="var(--tok-text)" fillOpacity={0.35 + (v / 15) * 0.6}>{ch}</text> : null}
          </g>
        );
      })}
      <line x1="0" x2="400" y1="200" y2="200" stroke="var(--tok-accent)" strokeWidth="1.5" className="cvx-cover-seal-line" />
    </svg>
  );
}

function NeedleArt() {
  return (
    <svg className="cvx-cover-svg" viewBox="0 0 400 400" role="img" aria-label="A moving mark on a higher and lower line">
      <text x="200" y="78" textAnchor="middle" className="cvx-cover-label" fill="var(--tok-muted)">HIGHER</text>
      <line x1="40" x2="360" y1="200" y2="200" stroke="var(--tok-accent)" strokeOpacity="0.7" strokeWidth="1.4" />
      <g className="cvx-cover-sway">
        <line x1="200" x2="200" y1="118" y2="282" stroke="var(--tok-text)" strokeWidth="2" />
        <circle cx="200" cy="200" r="6" fill="var(--tok-accent)" />
      </g>
      <text x="200" y="340" textAnchor="middle" className="cvx-cover-label" fill="var(--tok-muted)">BELOW</text>
    </svg>
  );
}

function DigitsArt() {
  const clipId = `cvx-digit-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const column = ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9', '0'];
  return (
    <svg className="cvx-cover-svg" viewBox="0 0 400 220" role="img" aria-label="Nearest cent, the last digit still moving">
      <text x="24" y="148" className="cvx-cover-digits" fill="var(--tok-text)" fontSize="96">0.0</text>
      <clipPath id={clipId}><rect x="262" y="36" width="100" height="140" /></clipPath>
      <g clipPath={`url(#${clipId})`}>
        <g className="cvx-cover-digit-roll">
          {column.map((digit, i) => (
            <text key={`${digit}-${i}`} x="270" y={148 + i * 110} className="cvx-cover-digits" fill="var(--tok-accent)" fontSize="96">{digit}</text>
          ))}
        </g>
      </g>
      <rect x="262" y="36" width="100" height="140" fill="none" stroke="var(--tok-accent)" strokeOpacity="0.45" />
    </svg>
  );
}

function BoardArt() {
  const cells = [];
  for (let row = 0; row < 8; row += 1) {
    for (let col = 0; col < 8; col += 1) {
      const dark = (row + col) % 2 === 1; // a8 (top left) and h1 (bottom right) are light
      cells.push(
        <rect
          key={`${row}-${col}`}
          x={24 + col * 44}
          y={24 + row * 44}
          width="44"
          height="44"
          fill={dark ? 'var(--tok-accent)' : 'none'}
          fillOpacity={dark ? 0.1 : 0}
          stroke="var(--tok-accent)"
          strokeOpacity="0.22"
        />,
      );
    }
  }
  return (
    <svg className="cvx-cover-svg" viewBox="0 0 400 400" role="img" aria-label="A chess board with one piece moving">
      {cells}
      <circle className="cvx-cover-step" cx="46" cy="46" r="12" fill="none" stroke="var(--tok-text)" strokeWidth="2.4" />
    </svg>
  );
}

function MarksArt() {
  const marks = { 0: 'x', 2: 'o', 4: 'x', 8: 'o' };
  return (
    <svg className="cvx-cover-svg" viewBox="0 0 400 400" role="img" aria-label="A tic tac toe grid filling in">
      {Array.from({ length: 9 }, (_, i) => {
        const col = i % 3;
        const row = Math.floor(i / 3);
        const x = 36 + col * 112;
        const y = 36 + row * 112;
        const mark = marks[i];
        return (
          <g key={i} className="cvx-cover-cell" style={{ animationDelay: `${i * 0.35}s` }}>
            <rect x={x} y={y} width="100" height="100" fill="none" stroke="var(--tok-accent)" strokeOpacity="0.35" />
            {mark === 'x' ? (
              <>
                <line x1={x + 24} y1={y + 24} x2={x + 76} y2={y + 76} stroke="var(--tok-text)" strokeWidth="3" />
                <line x1={x + 76} y1={y + 24} x2={x + 24} y2={y + 76} stroke="var(--tok-text)" strokeWidth="3" />
              </>
            ) : null}
            {mark === 'o' ? <circle cx={x + 50} cy={y + 50} r="26" fill="none" stroke="var(--tok-accent)" strokeWidth="3" /> : null}
          </g>
        );
      })}
    </svg>
  );
}

function PairArt() {
  return (
    <svg className="cvx-cover-svg" viewBox="0 0 400 400" role="img" aria-label="Two coins, one waiting for a matching amount">
      <circle cx="110" cy="150" r="54" fill="var(--tok-accent)" fillOpacity="0.16" stroke="var(--tok-accent)" strokeWidth="1.4" />
      <circle className="cvx-cover-pulse" cx="290" cy="150" r="54" fill="none" stroke="var(--tok-accent)" strokeWidth="1.4" strokeDasharray="4 6" />
      <line x1="164" y1="150" x2="236" y2="150" stroke="var(--tok-muted)" strokeDasharray="3 6" />
      <circle cx="150" cy="300" r="28" fill="var(--tok-accent)" fillOpacity="0.12" stroke="var(--tok-accent)" strokeOpacity="0.45" />
      <circle cx="250" cy="300" r="28" fill="var(--tok-accent)" fillOpacity="0.12" stroke="var(--tok-accent)" strokeOpacity="0.45" />
      <line x1="178" y1="300" x2="222" y2="300" stroke="var(--tok-accent)" strokeOpacity="0.45" />
      <text x="110" y="156" textAnchor="middle" className="cvx-cover-micro" fill="var(--tok-text)">1</text>
      <text x="290" y="156" textAnchor="middle" className="cvx-cover-micro" fill="var(--tok-muted)">open</text>
    </svg>
  );
}

export function CoverArt({ art, facts, monogram = '', compact = false }) {
  const f = facts || normalizeCoverFacts({});
  if (art === 'ledger') return <LedgerArt f={f} compact={compact} />;
  if (art === 'rings') return <RingsArt f={f} compact={compact} />;
  if (art === 'cipher') return <CipherArt f={f} compact={compact} />;
  if (art === 'needle') return <NeedleArt />;
  if (art === 'digits') return <DigitsArt />;
  if (art === 'board') return <BoardArt />;
  if (art === 'marks') return <MarksArt />;
  if (art === 'pair') return <PairArt />;
  return <SealArt f={f} monogram={monogram} compact={compact} />;
}

function monogramOf(title) {
  const t = String(title || '').trim();
  return t ? t.charAt(0).toUpperCase() : '';
}

export function CoinCoverBody({ art, layout, kicker, title, lede, live }) {
  const a = COVER_ARTS.includes(art) ? art : 'seal';
  const l = COVER_LAYOUTS.includes(layout) ? layout : 'split';
  const facts = coverFactsFromLive(live || {});
  return (
    <section className="cvx-tool cvx-cover" data-cover-art={a} data-cover-layout={l}>
      <div className="cvx-cover-text">
        {String(kicker || '').trim() ? <p className="cvx-cover-kicker">{kicker}</p> : null}
        <h1 className="cvx-cover-title" data-title-plain="1">{String(title || '').trim()}</h1>
        {String(lede || '').trim() ? <p className="cvx-cover-lede">{lede}</p> : null}
      </div>
      <div className="cvx-cover-art">
        <CoverArt art={a} facts={facts} monogram={monogramOf(title)} />
      </div>
    </section>
  );
}

/** The cover block of a parsed Studio page, or null. */
export function coverBlockOf(blocks) {
  const row = (Array.isArray(blocks) ? blocks : []).find((b) => b && b.type === 'CoinCover');
  return row ? (row.props || {}) : null;
}

// The page tokens an Explore card needs, from fixed names and checked values only. Dark only:
// a light background falls back to the dark default, as the page itself does.
const HEX6 = /^#[0-9a-f]{6}$/i;
function luminance(hex) {
  const [r, g, b] = [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16) / 255);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
export function coverCardTokens(root = {}) {
  const pick = (v, d) => (HEX6.test(String(v || '')) ? String(v) : d);
  const bg = pick(root?.colorBackground, '#05050A');
  return {
    '--tok-bg': luminance(bg) <= 0.2 ? bg : '#05050A',
    '--tok-text': pick(root?.colorText, '#F3F5F8'),
    '--tok-muted': pick(root?.colorMuted, '#9AA4B2'),
    '--tok-accent': pick(root?.colorAccent, '#49EACB'),
    ...studioFaceStyle({ headingFace: root?.headingFace }),
  };
}
