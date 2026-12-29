import { useEffect, useState } from 'react';
import { boardSquares, observeBoard } from '../../lib/covenantSpec/chessHistory.js';
import { pointKey } from '../../lib/covenantSpec/indexedValues.js';
import './eventReplay.css';

const names = { P:'pawn', N:'knight', B:'bishop', R:'rook', Q:'queen', K:'king' };

export function RecordedBoard({ board, previous, flip = false }) {
  const squares = boardSquares(board, previous, flip);
  if (!squares.length) return null;
  const pieces = squares.filter(s => s.piece).map(s =>
    s.square + ' ' + (s.piece[0] === 'w' ? 'white ' : 'black ') + names[s.piece[1]]);
  const changed = squares.filter(s => s.changed).map(s => s.square);
  return <div className="ev-board">
    <div role="img" aria-label={'Recorded board, ' + (flip ? 'black' : 'white') + ' at bottom. ' + pieces.join(', ')}>
      {squares.map(s => <span key={s.square} data-dark={s.dark} data-changed={s.changed}>
        {s.piece && <img src={'/pieces/' + s.piece + '.png'} alt="" draggable="false"/>}
      </span>)}
    </div>
    {previous && <p>{changed.length ? 'Changed squares include ' + changed.join(', ') : 'Piece positions unchanged'}</p>}
  </div>;
}

export default function ChessReplay({ origin, row, flip }) {
  const [history, update] = useState([]);
  const [picked, pick] = useState(null);
  const [open, expand] = useState(false);
  useEffect(() => { update(old => observeBoard(old, row, origin)); }, [origin, row]);
  if (history.length < 2) return null;
  const nth = history.findIndex(h => pointKey(h) === picked);
  const i = nth < 0 ? history.length - 1 : nth;
  const current = history[i];
  const previous = history[i - 1];
  const gap = previous && current.ply !== previous.ply + 1;
  return <details className="ev-chess" onToggle={e => expand(e.currentTarget.open)}>
    <summary>Review boards ({history.length} seen)</summary>
    {open && <>
      <p>Positions recorded in this tab. Reviewing a move leaves the game board unchanged.</p>
      <div>
        <button type="button" disabled={!previous} onClick={() => pick(pointKey(previous))}>Earlier</button>
        <span aria-live="polite">Ply {current.ply}</span>
        <button type="button" disabled={i === history.length - 1} onClick={() => pick(pointKey(history[i + 1]))}>Later</button>
      </div>
      {gap && <p>Intermediate positions were missed.</p>}
      <RecordedBoard board={current.board} previous={gap ? null : previous?.board} flip={flip}/>
      <code>{pointKey(current)}</code>
    </>}
  </details>;
}
