// StartBoard.jsx - a large, read only starting position for each board game event site.
// Shown before any stake. Live play still uses the game page boards; this never signs or sends.
import { C4_COLS, C4_ROWS, owner } from '../../lib/covexGames.js';
import {
  FLOW_STEPS, START_CAPTION, START_BOARD_HEX, boardCodes, pieceKey, squareName, startCodes, startSquares,
} from '../../lib/startBoard.js';
import './startBoard.css';


function CoordRails({ flip = false, files = 'abcdefgh', ranks = 8, children, className = '' }) {
  const fileList = flip ? [...files].reverse() : [...files];
  const rankList = flip ? [...Array(ranks)].map((_, i) => i + 1) : [...Array(ranks)].map((_, i) => ranks - i);
  return (
    <div className={`sb-rails${className ? ` ${className}` : ''}`}>
      <div className="sb-rails-ranks" aria-hidden="true">{rankList.map((n) => <span key={n}>{n}</span>)}</div>
      <div className="sb-rails-main">{children}</div>
      <div className="sb-rails-files" aria-hidden="true">{fileList.map((f) => <span key={f}>{f}</span>)}</div>
    </div>
  );
}

function ChessStart({ flip = false }) {
  const codes = boardCodes(START_BOARD_HEX);
  const { ys, xs } = startSquares(flip);
  return (
    <CoordRails flip={flip}>
      <div className="sb-grid sb-chess" role="img" aria-label={flip ? 'Chess starting position, Black at the near side' : 'Chess starting position, White at the near side'}>
        {ys.map((y) => xs.map((x) => {
          const key = pieceKey(codes[y * 8 + x]);
          const dark = (x + y) % 2 === 0;
          const sq = squareName(x, y);
          return (
            <div key={sq} className={`sb-sq ${dark ? 'is-dark' : 'is-light'}`} data-square={sq}>
              {key ? <img className="sb-piece" src={`/pieces/${key}.png`} alt="" draggable="false" /> : null}
            </div>
          );
        }))}
      </div>
    </CoordRails>
  );
}

function CheckersStart({ flip = false }) {
  const board = startCodes('checkers');
  const { ys, xs } = startSquares(flip);
  return (
    <CoordRails flip={flip}>
      <div className="sb-grid sb-ck" role="img" aria-label={flip ? 'Checkers starting position, dark at the near side' : 'Checkers starting position, light at the near side'}>
        {ys.map((r) => xs.map((c) => {
          const sq = r * 8 + c;
          const dark = (r + c) % 2 === 1;
          const p = board[sq];
          const who = owner(p);
          return (
            <div key={sq} className={`sb-sq ${dark ? 'is-dark' : 'is-light'}`}>
              {p ? <span className={`sb-man sb-man-${who}${p === 2 || p === 4 ? ' is-king' : ''}`} /> : null}
            </div>
          );
        }))}
      </div>
    </CoordRails>
  );
}

function Connect4Start() {
  return (
    <div className="sb-c4-rails">
      <div className="sb-c4" role="img" aria-label="Connect 4 starting position, empty 7 by 6 board">
        {Array.from({ length: C4_COLS }, (_, col) => (
          <div key={col} className="sb-c4-col" aria-hidden="true">
            {Array.from({ length: C4_ROWS }, (_, k) => (
              <span key={k} className="sb-c4-cell" />
            ))}
          </div>
        ))}
      </div>
      <div className="sb-c4-files" aria-hidden="true">{Array.from({ length: C4_COLS }, (_, col) => <span key={col}>{col + 1}</span>)}</div>
    </div>
  );
}

function TicStart() {
  return (
    <div className="sb-tic" role="img" aria-label="Tic tac toe starting position, empty 3 by 3 grid">
      {Array.from({ length: 9 }, (_, i) => <span key={i} className="sb-tic-cell" />)}
    </div>
  );
}

export function StartFlow({ steps = FLOW_STEPS, startLabel = 'Start a game', onStart, joinHint = 'Or join an open game in the lobby and match that amount.' }) {
  return (
    <div className="sb-flow">
      <ol className="sb-flow-steps">
        {steps.map((s) => <li key={s}>{s}</li>)}
      </ol>
      {onStart ? <button type="button" className="cs-btn cs-btn-solid sb-flow-go" onClick={onStart}>{startLabel}</button> : null}
      <p className="sb-flow-join">{joinHint}</p>
    </div>
  );
}

export default function StartBoard({ kind, flip = false, flipping = false, caption, compact = false }) {
  if (kind !== 'chess' && kind !== 'checkers' && kind !== 'connect4' && kind !== 'tic_match') return null;
  return (
    <figure className={`sb-wrap sb-kind-${kind}${compact ? ' is-compact' : ''}${flipping ? ' is-turning' : ''}${flip ? ' is-flipped' : ''}`} data-start-board={kind} data-flip={flip ? '1' : '0'}>
      <div className="sb-stage">
        {kind === 'chess' ? <ChessStart flip={flip} /> : null}
        {kind === 'checkers' ? <CheckersStart flip={flip} /> : null}
        {kind === 'connect4' ? <Connect4Start /> : null}
        {kind === 'tic_match' ? <TicStart /> : null}
      </div>
      <figcaption className="sb-cap">{caption || START_CAPTION[kind]}</figcaption>
    </figure>
  );
}
