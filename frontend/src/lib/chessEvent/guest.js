// The guest is the only judge of outcome. Same engine as the board.
// Illegal, unfinished, or forged hash chains produce no result (throw).
import {
  applyUci,
  newGame,
  outcomeOf,
  otherSide,
  sideToMoveIndex,
  SPECIAL,
  WINNER_BLACK,
  WINNER_DRAW,
  WINNER_WHITE,
} from './engine.js';
import { verifyHashChain } from './log.js';

export function replay({
  log,
  whiteAddr,
  blackAddr,
  initialClockMs,
  incrementMs,
  p1,
  p2,
  stakeSompi,
  potId,
}) {
  if (!log) throw new Error('no move log');
  if (String(log.potId).toLowerCase() !== String(potId || log.potId).toLowerCase()) {
    throw new Error('log match id does not match this match');
  }
  verifyHashChain(log);

  const game = newGame();
  let whiteMs = Number(initialClockMs) || 0;
  let blackMs = Number(initialClockMs) || 0;
  const inc = Number(incrementMs) || 0;
  const timed = whiteMs > 0;
  const white = String(whiteAddr || '').toLowerCase();
  const black = String(blackAddr || '').toLowerCase();

  let winner = null;
  let reason = null;
  let numPlies = 0;

  for (let i = 0; i < log.plies.length; i++) {
    const ply = log.plies[i];
    const side = sideToMoveIndex(game);
    const mover = side === WINNER_WHITE ? white : black;
    const waiter = side === WINNER_WHITE ? black : white;
    const signer = String(ply.signerAddress || '').toLowerCase();
    if (!ply.signature) throw new Error(`ply ${i} has no signature`);
    if (ply.uci === SPECIAL.flag) {
      if (signer && waiter && signer !== waiter) {
        throw new Error(`flag ply ${i} must be signed by the waiting player`);
      }
    } else if (signer && mover && signer !== mover) {
      throw new Error(`ply ${i} signed by the side that is not to move`);
    }

    if (timed && ply.uci !== SPECIAL.flag) {
      const clock = side === WINNER_WHITE ? whiteMs : blackMs;
      const elapsed = Number(ply.elapsedMs);
      if (!Number.isFinite(elapsed) || elapsed < 0) throw new Error(`ply ${i} has a bad clock`);
      // Mate already on the board would have ended the loop last ply.
      if (elapsed > clock) {
        winner = otherSide(side);
        reason = 'flag';
        numPlies = i + 1;
        break;
      }
      const remaining = clock - elapsed + inc;
      if (Number(ply.remainingClockMs) !== remaining) {
        throw new Error(`ply ${i} clock does not match the signed remaining time`);
      }
      if (side === WINNER_WHITE) whiteMs = remaining;
      else blackMs = remaining;
    }

    if (ply.uci === SPECIAL.flag) {
      winner = otherSide(side);
      reason = 'flag';
      numPlies = i + 1;
      break;
    }

    const applied = applyUci(game, ply.uci);
    numPlies = i + 1;
    if (applied.special === 'resign') {
      winner = applied.winner;
      reason = 'resign';
      break;
    }
    if (applied.special === 'draw') {
      winner = WINNER_DRAW;
      reason = applied.reason;
      break;
    }
    const out = outcomeOf(game);
    if (out.terminal) {
      winner = out.winner;
      reason = out.reason;
      break;
    }
  }

  if (winner == null) {
    throw new Error('game unfinished: no mate, draw, resign, or flag');
  }

  const winnerCode = winner;
  if (winnerCode !== WINNER_WHITE && winnerCode !== WINNER_BLACK && winnerCode !== WINNER_DRAW) {
    throw new Error('winner must be white, black, or draw');
  }
  if (winnerCode === WINNER_WHITE && !white) throw new Error('white seat is empty');
  if (winnerCode === WINNER_BLACK && !black) throw new Error('black seat is empty');

  return {
    winner: winnerCode,
    reason,
    numPlies,
    fen: game.fen(),
    white,
    black,
    p1: p1 || null,
    p2: p2 || null,
    stakeSompi: Number(stakeSompi) || 0,
    potId: log.potId,
    publicInputs: {
      pot_id: log.potId,
      p1: p1 || null,
      p2: p2 || null,
      stake: Number(stakeSompi) || 0,
      winner_code: winnerCode,
    },
  };
}

export { WINNER_WHITE, WINNER_BLACK, WINNER_DRAW };
