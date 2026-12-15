import { CHESSCOM_DARK, CHESSCOM_FRAME, CHESSCOM_LIGHT, chessComPieceSrc } from '../lib/chessComPieces.js';

const BACK = ['rook', 'knight', 'bishop', 'queen', 'king', 'bishop', 'knight', 'rook'];
const FILES = 'abcdefgh';
const RANKS = [8, 7, 6, 5, 4, 3, 2, 1];

const GRID = {
  display: 'grid',
  gridTemplateColumns: 'repeat(8, minmax(0, 1fr))',
  gridTemplateRows: 'repeat(8, minmax(0, 1fr))',
  width: '100%',
  height: '100%',
  aspectRatio: '1 / 1',
  overflow: 'hidden',
};

export default function ChessMiniBoard({
  className = '',
  framed = true,
  coords = false,
  variant = 'start',
}) {
  const empty = variant === 'empty';
  const grid = (
    <div
      role="img"
      aria-label="chess board, 8 by 8"
      className="relative"
      data-chess-mini={variant}
      style={GRID}
    >
      {RANKS.flatMap((rank, r) => FILES.split('').map((file, c) => {
        const dark = (r + c) % 2 === 1;
        let kind = null;
        let side = null;
        if (!empty) {
          if (r === 0) { side = 'dark'; kind = BACK[c]; }
          else if (r === 1) { side = 'dark'; kind = 'pawn'; }
          else if (r === 6) { side = 'light'; kind = 'pawn'; }
          else if (r === 7) { side = 'light'; kind = BACK[c]; }
        }
        const src = kind ? chessComPieceSrc(side, kind) : '';
        const fileLabel = coords && r === 7;
        const rankLabel = coords && c === 0;
        return (
          <div
            key={`${file}${rank}`}
            className="relative flex items-center justify-center"
            style={{
              background: dark ? CHESSCOM_DARK : CHESSCOM_LIGHT,
              minWidth: 0,
              minHeight: 0,
              overflow: 'hidden',
              aspectRatio: '1 / 1',
            }}
          >
            {src ? (
              <img
                src={src}
                alt=""
                draggable={false}
                style={{
                  width: '88%',
                  height: '88%',
                  objectFit: 'contain',
                  pointerEvents: 'none',
                  display: 'block',
                }}
              />
            ) : null}
            {fileLabel ? (
              <span
                aria-hidden="true"
                className="pointer-events-none absolute bottom-0 right-0.5 text-[8px] font-semibold leading-none sm:text-[9px]"
                style={{ color: dark ? CHESSCOM_LIGHT : CHESSCOM_DARK }}
              >
                {file}
              </span>
            ) : null}
            {rankLabel ? (
              <span
                aria-hidden="true"
                className="pointer-events-none absolute left-0.5 top-0 text-[8px] font-semibold leading-none sm:text-[9px]"
                style={{ color: dark ? CHESSCOM_LIGHT : CHESSCOM_DARK }}
              >
                {rank}
              </span>
            ) : null}
          </div>
        );
      }))}
    </div>
  );
  if (!framed) return grid;
  return (
    <div
      className={className}
      data-chess-card="board"
      data-chess-variant={variant}
      style={{
        background: CHESSCOM_FRAME,
        padding: '3.2%',
        width: '100%',
        height: 'auto',
        aspectRatio: '1 / 1',
        boxSizing: 'border-box',
        boxShadow: 'inset 0 1px 0 rgba(255,255,255,0.08), 0 18px 40px rgba(0,0,0,0.45)',
      }}
    >
      {grid}
    </div>
  );
}
