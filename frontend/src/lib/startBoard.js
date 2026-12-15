// startBoard.js - starting position helpers and visitor copy for the game event sites.
// Colour and side are drawn on Kaspa by the covenant (commit then reveal). This file
// never signs or sends, and it does not decide an outcome.
import { boardCodes, pieceKey, squareName } from './chessTable.js';
import { boardBytes, checkersStartHex } from './covexGames.js';

/** Covenant board hex for the standard chess starting position (a1 first, 64 bytes). */
export const START_BOARD_HEX = (
  '0402030506030204'
  + '0101010101010101'
  + '00'.repeat(32)
  + '0909090909090909'
  + '0c0a0b0d0e0b0a0c'
);

export const BOARD_GAME_KINDS = Object.freeze(['chess', 'tic_match', 'connect4', 'checkers']);
export const isBoardGame = (kind) => BOARD_GAME_KINDS.includes(kind);

export function startCodes(kind) {
  if (kind === 'chess') return boardCodes(START_BOARD_HEX);
  if (kind === 'checkers') return boardBytes(checkersStartHex(), 64);
  if (kind === 'connect4') return new Array(42).fill(0);
  if (kind === 'tic_match') return new Array(9).fill(0);
  return null;
}

export function startSquares(flip) {
  const ys = flip ? [0, 1, 2, 3, 4, 5, 6, 7] : [7, 6, 5, 4, 3, 2, 1, 0];
  const xs = flip ? [7, 6, 5, 4, 3, 2, 1, 0] : [0, 1, 2, 3, 4, 5, 6, 7];
  return { ys, xs };
}

export { boardCodes, pieceKey, squareName };

export const START_CAPTION = Object.freeze({
  chess: 'Starting position, every piece in its place.',
  checkers: 'Starting position, 12 light and 12 dark. After a second player joins, who moves first is drawn on Kaspa by a commit and reveal. Nobody picks a side.',
  connect4: 'Empty board, 7 columns by 6 rows. After a second player joins, who drops first is drawn on Kaspa by a commit and reveal. Nobody picks a side.',
  tic_match: 'Empty grid. After a second player joins, who places the first mark is drawn on Kaspa by a commit and reveal. Nobody picks a side.',
});

export const DRAW_COPY = Object.freeze({
  pending: 'Colour and side are assigned at random on Kaspa. The opener commits a secret, the joiner adds a salt, and revealing them lets the covenant draw the result. If the opener never reveals, the game is forfeited to the joiner.',
  drawing: 'The covenant is drawing colour and side from the revealed secret and the joiner salt.',
  chess_white: 'You play White. The board stays on your side.',
  chess_black: 'You play Black. The board turns so your pieces sit on the near side.',
  chess_white_watch: 'White was drawn for the opener or joiner shown on the chain.',
  chess_black_watch: 'Black was drawn for the opener or joiner shown on the chain.',
  first: 'You move first.',
  second: 'You move second.',
  first_watch: 'First move was drawn on Kaspa.',
  second_watch: 'Second move was drawn on Kaspa.',
});

export function drawResult({ kind, myColor, myFirst, you = true } = {}) {
  if (kind === 'chess') {
    if (myColor === 'white') return { kind, role: 'white', label: 'White', you, text: you ? DRAW_COPY.chess_white : DRAW_COPY.chess_white_watch };
    if (myColor === 'black') return { kind, role: 'black', label: 'Black', you, text: you ? DRAW_COPY.chess_black : DRAW_COPY.chess_black_watch };
  }
  if (myFirst === true) return { kind, role: 'first', label: 'First', you, text: you ? DRAW_COPY.first : DRAW_COPY.first_watch };
  if (myFirst === false) return { kind, role: 'second', label: 'Second', you, text: you ? DRAW_COPY.second : DRAW_COPY.second_watch };
  return null;
}

export function shouldPlayDrawAnimation({ ready, ply = 0, id } = {}) {
  if (!ready) return false;
  if (Number(ply) > 0) return false;
  if (!id) return true;
  try { return sessionStorage.getItem(`covex-draw-anim:${id}`) !== '1'; } catch { return true; }
}

export function markDrawAnimationShown(id) {
  if (!id) return;
  try { sessionStorage.setItem(`covex-draw-anim:${id}`, '1'); } catch { /* private mode */ }
}

export const FLOW_STEPS = Object.freeze([
  'Start a game by putting in a deposit, or join an open game in the lobby and match that amount.',
  'A second player joins with the same amount. Both amounts sit in the covenant.',
  'Colour and side are drawn on Kaspa by a commit and reveal. The board then turns to your side.',
]);
