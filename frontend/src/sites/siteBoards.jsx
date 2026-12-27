// siteBoards.jsx - the visual parts of the covenant sites.
// Charts read only the numbers they are given (chain state or signed price rounds). The
// practice boards run in this browser only, use the same move rules the site's builders use,
// and never sign or send anything.
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  C4_COLS, C4_ROWS, boardBytes, c4DropRow, c4LineAt, checkersMoves, checkersStartHex, owner,
} from '../lib/covexGames.js';
import { ticWinner } from '../lib/gamePlay.js';
import { uint64 } from '../lib/exactUint.js';
import { sharePercent } from '../lib/eventAmountDisplay.js';
import { chartPrice } from './siteKinds.js';
import { kasText } from '../lib/covenantGames.js';

const fmtUsd = (v) => (v >= 1 ? `$${v.toFixed(2)}` : `$${v.toFixed(4)}`);

/* * Live KAS-USD chart from signed price rounds, with the event's line or ranges drawn on it. */
export function PriceChart({ points = [], lines = [], hitIndex = null, height = 220, label = 'KAS-USD, signed price rounds' }) {
  const W = 640;
  const H = height;
  const pad = { l: 8, r: Math.max(64, ...lines.map(v => chartPrice(v).length * 8 + 14)), t: 16, b: 26 };
  const data = points.length ? points : [];
  const ys = [...data.map((p) => p[1]), ...lines.map(Number)].filter((v) => Number.isFinite(v) && v > 0);
  const lo = ys.length ? Math.min(...ys) : 0;
  const hi = ys.length ? Math.max(...ys) : 1;
  const span = hi - lo || hi * 0.05 || 1;
  const yMin = lo - span * 0.18;
  const yMax = hi + span * 0.18;
  const x0 = data.length ? data[0][0] : 0;
  const x1 = data.length ? data[data.length - 1][0] : 1;
  const X = (t) => pad.l + ((t - x0) / (x1 - x0 || 1)) * (W - pad.l - pad.r);
  const Y = (v) => pad.t + (1 - (v - yMin) / (yMax - yMin || 1)) * (H - pad.t - pad.b);
  const path = data.map((p, i) => `${i ? 'L' : 'M'}${X(p[0]).toFixed(1)},${Y(p[1]).toFixed(1)}`).join(' ');
  const area = data.length ? `${path} L${X(x1).toFixed(1)},${H - pad.b} L${X(x0).toFixed(1)},${H - pad.b} Z` : '';
  const last = data[data.length - 1];
  const bands = lines.length === 3 ? [yMax, ...lines.map(Number).sort((a, b) => b - a), yMin] : null;
  const dense = lines.some((v, i) => lines.slice(i+1).some(other => Math.abs(Y(v) - Y(other)) < 16));
  return (
    <figure className="cs-chart" aria-label={label}>
      <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" aria-label={last ? `${label}. Latest ${chartPrice(last[1])}.` : `${label}. No round yet.`}>
        <defs>
          <linearGradient id="cs-area" x1="0" x2="0" y1="0" y2="1">
            <stop offset="0" stopColor="var(--cs-accent)" stopOpacity="0.35" />
            <stop offset="1" stopColor="var(--cs-accent)" stopOpacity="0" />
          </linearGradient>
        </defs>
        {bands ? bands.slice(0, 4).map((top, i) => {
          const bot = bands[i + 1];
          const band = 3 - i;
          return <rect key={band} x={pad.l} width={W - pad.l - pad.r} y={Y(top)} height={Math.max(0, Y(bot) - Y(top))} className={`cs-band${hitIndex === band ? ' cs-band-hit' : ''}`} data-band={band} />;
        }) : null}
        {[0.25, 0.5, 0.75].map((f) => <line key={f} x1={pad.l} x2={W - pad.r} y1={pad.t + f * (H - pad.t - pad.b)} y2={pad.t + f * (H - pad.t - pad.b)} className="cs-grid" />)}
        {area ? <path d={area} fill="url(#cs-area)" /> : null}
        {path ? <path d={path} className="cs-line cs-draw" pathLength="1" /> : null}
        {lines.map((v) => (
          <g key={v}>
            <line x1={pad.l} x2={W - pad.r} y1={Y(Number(v))} y2={Y(Number(v))} className="cs-threshold" />
            {!dense && <text x={W - pad.r + 6} y={Y(Number(v)) + 4} className="cs-axis cs-axis-line">{chartPrice(v)}</text>}
          </g>
        ))}
        {last ? (
          <g>
            <circle cx={X(last[0])} cy={Y(last[1])} r="10" className="cs-ping" />
            <circle cx={X(last[0])} cy={Y(last[1])} r="4.5" className="cs-dot" />
          </g>
        ) : null}
        {lines.every((l) => Math.abs(Y(Number(l)) - (pad.t + 4)) > 16) ? <text x={W - pad.r + 6} y={pad.t + 8} className="cs-axis">{fmtUsd(yMax)}</text> : null}
        <text x={W - pad.r + 6} y={H - pad.b} className="cs-axis">{fmtUsd(Math.max(0, yMin))}</text>
      </svg>
      {dense && <div className="cs-fine cs-mono">Thresholds {lines.map(chartPrice).join(', ')}</div>}
      <figcaption className="cs-chart-cap">
        <span>{label}</span>
        {last ? <strong className="cs-mono">{chartPrice(last[1])}</strong> : <span>No round yet</span>}
      </figcaption>
    </figure>
  );
}

/** Four pools as bars, sized from the chain state. */
export function PoolBars({ sizes: input = [], labels = [], hitIndex = null }) {
  const sizes = input.map(uint64);
  if (sizes.length !== 4 || sizes.includes(null)) return <p role="status">Pool amounts unavailable.</p>;
  const max = sizes.reduce((a, b) => a > b ? a : b, 1n);
  const total = sizes.reduce((a, b) => a + b, 0n);
  if (uint64(total) === null) return <p role="status">Pool amounts unavailable.</p>;
  return (
    <div className="cs-pools" role="list" aria-label="Pool sizes">
      {sizes.map((s, i) => (
        <div key={labels[i] || i} className={`cs-pool${hitIndex === i ? ' cs-pool-hit' : ''}`} role="listitem">
          <div className="cs-pool-track"><span className="cs-pool-fill" style={{ '--h': `${Math.max(4, sharePercent(s, max))}%`, '--d': `${i * 90}ms` }} /></div>
          <span className="cs-pool-kas cs-mono">{kasText(s) || '0 KAS'}</span>
          <span className="cs-pool-label">{labels[i]}</span>
          <span className="cs-pool-share">{total ? `${sharePercent(s, total)}%` : '0%'}</span>
        </div>
      ))}
    </div>
  );
}

/** Higher or lower as a tug bar. */
export function SideBar({ higher: high, lower: low, nHigh, nLow }) {
  const higher = uint64(high), lower = uint64(low);
  const tot = higher === null || lower === null ? null : uint64(higher + lower);
  if (tot === null) return <p role="status">Side amounts unavailable.</p>;
  const pct = tot ? sharePercent(higher, tot) : 50;
  return (
    <div className="cs-sides" aria-label={`Higher side ${kasText(higher) || '0 KAS'}, lower side ${kasText(lower) || '0 KAS'}`}>
      <div className={`cs-sides-bar${tot ? '' : ' cs-sides-empty'}`}>{tot ? <><span className="cs-sides-h" style={{ width: `${pct}%` }} /><span className="cs-sides-l" style={{ width: `${100 - pct}%` }} /></> : null}</div>
      <div className="cs-sides-legend">
        <span><b className="cs-swatch cs-swatch-h" />At the line or higher, {kasText(higher) || '0 KAS'}{nHigh != null ? ', ' + nHigh : ''}</span>
        <span><b className="cs-swatch cs-swatch-l" />Below, {kasText(lower) || '0 KAS'}{nLow != null ? ', ' + nLow : ''}</span>
      </div>
    </div>
  );
}

/** Countdown ring: progress 0..1 of the interval used up. */
export function CountdownRing({ progress = 0, big = '', small = '', tone = 'ok' }) {
  const r = 84;
  const c = 2 * Math.PI * r;
  const p = Math.min(1, Math.max(0, Number(progress) || 0));
  return (
    <div className={`cs-ring cs-ring-${tone}`}>
      <svg viewBox="0 0 200 200" role="img" aria-label={`${big} ${small}`.trim()}>
        <circle cx="100" cy="100" r={r} className="cs-ring-track" />
        <circle cx="100" cy="100" r={r} className="cs-ring-fill" strokeDasharray={c} strokeDashoffset={c * p} transform="rotate(-90 100 100)" />
        <circle cx="100" cy="100" r={r - 14} className="cs-ring-pulse" />
      </svg>
      <div className="cs-ring-text">
        <strong className="cs-mono">{big}</strong>
        <span>{small}</span>
      </div>
    </div>
  );
}

function PracticeNote({ children }) {
  return <p className="cs-practice-note"><span className="cs-practice-tag">Practice</span>{children || 'This board runs in your browser only. Nothing is signed or sent.'}</p>;
}

/** Local Connect 4 with the drop animation, using the same gravity and line rules. */
export function PracticeConnect4() {
  const [board, setBoard] = useState(() => new Array(42).fill(0));
  const [turn, setTurn] = useState(1);
  const [last, setLast] = useState(-1);
  const [line, setLine] = useState(null);
  const full = board.every(Boolean);
  const drop = (col) => {
    if (line) return;
    const r = c4DropRow(board, col);
    if (r < 0) return;
    const b = board.slice();
    b[r * C4_COLS + col] = turn;
    const l = c4LineAt(b, r, col, turn);
    setBoard(b);
    setLast(r * C4_COLS + col);
    setLine(l);
    if (!l) setTurn(turn === 1 ? 2 : 1);
  };
  const reset = () => { setBoard(new Array(42).fill(0)); setTurn(1); setLast(-1); setLine(null); };
  return (
    <div className="cs-practice">
      <p className="cs-board-status" aria-live="polite">{line ? `Player ${turn} connects four.` : full ? 'Full board: a draw.' : `Player ${turn} to drop.`}</p>
      <div className="cs-c4-rails">
        <div className="cs-c4" role="grid" aria-label="Practice Connect 4 board">
          {Array.from({ length: C4_COLS }, (_, col) => (
            <button key={col} type="button" className="cs-c4-col" onClick={() => drop(col)} disabled={!!line || c4DropRow(board, col) < 0} aria-label={`Drop in column ${col + 1}`}>
              {Array.from({ length: C4_ROWS }, (_, k) => {
                const rr = C4_ROWS - 1 - k;
                const i = rr * C4_COLS + col;
                const v = board[i];
                return (
                  <span key={rr} className={`cs-c4-cell${line && line.includes(i) ? ' cs-win' : ''}`}>
                    {v ? <span className={`cs-disc cs-p${v}${i === last ? ' cs-drop' : ''}`} style={i === last ? { '--fall': `${-(C4_ROWS - rr) * 112}%` } : undefined} /> : null}
                  </span>
                );
              })}
            </button>
          ))}
        </div>
        <div className="cs-c4-files" aria-hidden="true">{Array.from({ length: C4_COLS }, (_, col) => <span key={col}>{col + 1}</span>)}</div>
      </div>
      <div className="cs-practice-foot"><PracticeNote /><button type="button" className="cs-btn cs-btn-ghost" onClick={reset}>Reset</button></div>
    </div>
  );
}

/** Local checkers with forced captures and multi jumps, using the site's move generator. */
export function PracticeCheckers() {
  const [board, setBoard] = useState(() => boardBytes(checkersStartHex(), 64));
  const [side, setSide] = useState(1);
  const [chain, setChain] = useState(64);
  const [sel, setSel] = useState(-1);
  const moves = useMemo(() => checkersMoves(board, side, chain), [board, side, chain]);
  const from = useMemo(() => new Set(moves.map((m) => m.from)), [moves]);
  const targets = useMemo(() => new Map(moves.filter((m) => m.from === sel).map((m) => [m.to, m])), [moves, sel]);
  const forced = moves.some((m) => m.kind === 'jump');
  const tap = (sq) => {
    const m = targets.get(sq);
    if (m) {
      const b = board.slice();
      let p = b[m.from];
      b[m.from] = 0;
      if (m.over != null) b[m.over] = 0;
      const row = Math.floor(m.to / 8);
      const crowned = (p === 1 && row === 7) || (p === 3 && row === 0);
      if (p === 1 && row === 7) p = 2;
      if (p === 3 && row === 0) p = 4;
      b[m.to] = p;
      setBoard(b);
      const more = m.kind === 'jump' && !crowned ? checkersMoves(b, side, m.to) : [];
      if (more.length) { setChain(m.to); setSel(m.to); } else { setChain(64); setSel(-1); setSide(side === 1 ? 2 : 1); }
      return;
    }
    if (from.has(sq) && chain === 64) setSel(sq);
  };
  const reset = () => { setBoard(boardBytes(checkersStartHex(), 64)); setSide(1); setChain(64); setSel(-1); };
  const status = moves.length === 0 ? `Player ${side === 1 ? 2 : 1} wins: no move left.` : `${side === 1 ? 'Light' : 'Dark'} to move${forced ? ', a capture must be taken' : ''}.`;
  return (
    <div className="cs-practice">
      <p className="cs-board-status" aria-live="polite">{status}</p>
      <div className="cs-ck" role="grid" aria-label="Practice checkers board">
        {Array.from({ length: 64 }, (_, k) => {
          const r = 7 - Math.floor(k / 8);
          const c = k % 8;
          const sq = r * 8 + c;
          const dark = (r + c) % 2 === 1;
          const p = board[sq];
          const canPick = from.has(sq) && chain === 64;
          const isTarget = targets.has(sq);
          return (
            <button
              key={sq}
              type="button"
              className={`cs-ck-sq${dark ? ' cs-ck-dark' : ''}${sel === sq ? ' cs-ck-sel' : ''}${isTarget ? ' cs-ck-target' : ''}${canPick ? ' cs-ck-pick' : ''}`}
              onClick={() => tap(sq)}
              disabled={!dark || (!canPick && !isTarget)}
              aria-label={`${String.fromCharCode(97 + c)}${r + 1}${p ? (owner(p) === 1 ? ' light' : ' dark') + (p === 2 || p === 4 ? ' king' : '') : ''}${isTarget ? ', move here' : ''}`}
            >
              {p ? <span className={`cs-piece cs-piece-${owner(p)}${p === 2 || p === 4 ? ' cs-king' : ''}`} /> : null}
            </button>
          );
        })}
      </div>
      <div className="cs-practice-foot"><PracticeNote /><button type="button" className="cs-btn cs-btn-ghost" onClick={reset}>Reset</button></div>
    </div>
  );
}

/** Local tic tac toe grid. */
export function PracticeTic() {
  const [cells, setCells] = useState(() => new Array(9).fill(0));
  const [turn, setTurn] = useState(1);
  const w = ticWinner(cells);
  const full = cells.every(Boolean);
  const tap = (i) => {
    if (w || cells[i]) return;
    const c = cells.slice();
    c[i] = turn;
    setCells(c);
    if (!ticWinner(c)) setTurn(turn === 1 ? 2 : 1);
  };
  return (
    <div className="cs-practice">
      <p className="cs-board-status" aria-live="polite">{w ? `${w === 1 ? 'X' : 'O'} wins.` : full ? 'Draw.' : `${turn === 1 ? 'X' : 'O'} to move.`}</p>
      <div className="cs-tic" role="grid" aria-label="Practice tic tac toe grid">
        {cells.map((v, i) => (
          <button key={i} type="button" className="cs-tic-cell" onClick={() => tap(i)} disabled={!!w || !!v} aria-label={`Square ${i + 1}${v ? (v === 1 ? ' X' : ' O') : ''}`}>
            {v === 1 ? <svg viewBox="0 0 40 40" className="cs-mark cs-mark-x"><path d="M9 9l22 22M31 9L9 31" /></svg> : null}
            {v === 2 ? <svg viewBox="0 0 40 40" className="cs-mark cs-mark-o"><circle cx="20" cy="20" r="12" /></svg> : null}
          </button>
        ))}
      </div>
      <div className="cs-practice-foot"><PracticeNote /><button type="button" className="cs-btn cs-btn-ghost" onClick={() => { setCells(new Array(9).fill(0)); setTurn(1); }}>Reset</button></div>
    </div>
  );
}

/** A read-only board for a live instance's state (used in history and cards). */
export function MiniBoard({ kind, state }) {
  if (kind === 'connect4') {
    const b = boardBytes(state?.board, 42);
    return (
      <div className="cs-mini cs-mini-c4" aria-hidden="true">
        {Array.from({ length: 42 }, (_, k) => {
          const r = C4_ROWS - 1 - Math.floor(k / C4_COLS);
          const v = b[r * C4_COLS + (k % C4_COLS)];
          return <span key={k} className={v ? `cs-p${v}` : ''} />;
        })}
      </div>
    );
  }
  if (kind === 'tic_match') {
    return (
      <div className="cs-mini cs-mini-tic" aria-hidden="true">
        {Array.from({ length: 9 }, (_, i) => <span key={i}>{Number(state?.[`c${i}`]) === 1 ? 'X' : Number(state?.[`c${i}`]) === 2 ? 'O' : ''}</span>)}
      </div>
    );
  }
  return null;
}

/** A number that counts up smoothly to its value (block score, totals). */
export function Ticker({ value, format = (v) => Math.floor(v).toLocaleString('en-US') }) {
  const [shown, setShown] = useState(value);
  // What is on screen right now. Each new value eases from here, so a value that arrives while the
  // last one is still easing never makes the number jump back (it used to restart from the old
  // target four times a second), and a slightly older reading never counts the score down.
  const ref = useRef(value);
  useEffect(() => {
    if (value == null) return undefined;
    const from = ref.current;
    if (from == null || Math.abs(value - from) > 5000) { ref.current = value; setShown(value); return undefined; }
    if (value <= from) return undefined;
    const t0 = performance.now();
    let raf = 0;
    const step = (t) => {
      const f = Math.min(1, (t - t0) / 400);
      const v = from + (value - from) * f;
      ref.current = v;
      setShown(v);
      if (f < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [value]);
  return <>{shown == null ? '...' : format(shown)}</>;
}
