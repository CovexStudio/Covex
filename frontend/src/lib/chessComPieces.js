// Chess.com green board and self-hosted wood Staunton piece files.
// BoardGrid, the /chess hall, Explore cards, and the Studio ChessBoard block all read this.

export const CHESSCOM_LIGHT = '#ebecd0';
export const CHESSCOM_DARK = '#739552';
export const CHESSCOM_LAST = 'rgba(255, 255, 51, 0.55)';
export const CHESSCOM_FRAME = '#312e2b';

const KIND = Object.freeze({
  king: 'K', queen: 'Q', rook: 'R', bishop: 'B', knight: 'N', pawn: 'P',
});

export const CHESSCOM_PIECE_FILES = Object.freeze([
  'wK', 'wQ', 'wR', 'wB', 'wN', 'wP',
  'bK', 'bQ', 'bR', 'bB', 'bN', 'bP',
]);

export function chessComPieceSrc(side, kind) {
  const letter = KIND[kind];
  if (!letter) return '';
  const color = side === 'light' || side === 'w' || side === 'white' ? 'w' : 'b';
  return `/pieces/${color}${letter}.png`;
}

export function chessComPiecePath(key) {
  return CHESSCOM_PIECE_FILES.includes(key) ? `/pieces/${key}.png` : '';
}

const PIECE_KIND_WORD = Object.freeze({
  K: 'king', Q: 'queen', R: 'rook', B: 'bishop', N: 'knight', P: 'pawn',
});

/** Accessible name for a Staunton piece key such as wK. Empty when the key is unknown. */
export function chessComPieceAlt(key) {
  const token = String(key || '');
  const color = token[0] === 'w' ? 'White' : token[0] === 'b' ? 'Black' : '';
  const kind = PIECE_KIND_WORD[token[1]];
  if (!color || !kind) return '';
  return `${color} ${kind}`;
}
