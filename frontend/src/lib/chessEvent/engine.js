// One FIDE rules engine for the board and the guest. chess.js implements standard
// play (chess.com / FIDE): legality, mate, stalemate, castling, en passant,
// promotion including underpromotion, threefold, 50-move, insufficient material.
// No Chess960, no variants, no premove, no takeback.
import { Chess } from 'chess.js';

export const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
export const WINNER_WHITE = 0;
export const WINNER_BLACK = 1;
export const WINNER_DRAW = 2;

export const SPECIAL = Object.freeze({
  resign: 'resign',
  flag: 'flag',
  draw: 'draw',
});

export function parseUci(uci) {
  const mv = String(uci || '').trim().toLowerCase();
  if (mv === SPECIAL.resign || mv === SPECIAL.flag || mv === SPECIAL.draw) return { special: mv };
  if (!/^[a-h][1-8][a-h][1-8][qrbn]?$/.test(mv)) {
    throw new Error(`unparseable UCI move "${uci}"`);
  }
  return {
    from: mv.slice(0, 2),
    to: mv.slice(2, 4),
    promotion: mv.length === 5 ? mv[4] : undefined,
  };
}

export function toUci(move) {
  if (!move) return '';
  if (move.special) return move.special;
  return `${move.from}${move.to}${move.promotion || ''}`;
}

export function newGame(fen = START_FEN) {
  return new Chess(fen);
}

export function fenOf(game) {
  return game.fen();
}

export function turnOf(game) {
  return game.turn(); // 'w' | 'b'
}

export function sideToMoveIndex(game) {
  return game.turn() === 'w' ? WINNER_WHITE : WINNER_BLACK;
}

export function otherSide(side) {
  if (side === WINNER_WHITE) return WINNER_BLACK;
  if (side === WINNER_BLACK) return WINNER_WHITE;
  return WINNER_DRAW;
}

export function legalMoves(game, square) {
  return game.moves({ square, verbose: true });
}

export function pieceAt(game, square) {
  return game.get(square);
}

/** Apply one UCI ply. Throws on illegal / unfinished specials that are not terminal draws. */
export function applyUci(game, uci) {
  const parsed = parseUci(uci);
  if (parsed.special === SPECIAL.resign) {
    return { special: 'resign', winner: otherSide(sideToMoveIndex(game)), reason: 'resign' };
  }
  if (parsed.special === SPECIAL.flag) {
    return { special: 'flag', winner: otherSide(sideToMoveIndex(game)), reason: 'flag' };
  }
  if (parsed.special === SPECIAL.draw) {
    if (!isDrawPosition(game)) {
      throw new Error('draw claim is not legal in this position');
    }
    return { special: 'draw', winner: WINNER_DRAW, reason: drawReason(game) };
  }
  let moved;
  try {
    moved = game.move({
      from: parsed.from,
      to: parsed.to,
      promotion: parsed.promotion,
    });
  } catch (cause) {
    throw new Error(`illegal move "${uci}" in this position`, { cause });
  }
  if (!moved) throw new Error(`illegal move "${uci}" in this position`);
  return { special: null, san: moved.san, uci: toUci(moved) };
}

export function isDrawPosition(game) {
  return game.isStalemate()
    || game.isThreefoldRepetition()
    || game.isInsufficientMaterial()
    || game.isDraw();
}

export function drawReason(game) {
  if (game.isStalemate()) return 'stalemate';
  if (game.isThreefoldRepetition()) return 'threefold';
  if (game.isInsufficientMaterial()) return 'insufficient';
  if (game.isDraw()) return 'fifty-move';
  return 'draw';
}

export function outcomeOf(game) {
  if (game.isCheckmate()) {
    // Side to move is checkmated.
    return {
      terminal: true,
      winner: otherSide(sideToMoveIndex(game)),
      reason: 'checkmate',
    };
  }
  if (isDrawPosition(game)) {
    return { terminal: true, winner: WINNER_DRAW, reason: drawReason(game) };
  }
  return { terminal: false, winner: null, reason: null };
}

export function cloneFen(fen) {
  return new Chess(fen);
}
