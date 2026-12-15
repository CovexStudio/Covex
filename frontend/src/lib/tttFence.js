// Fence for the unfinished grid scripts (owner t15u to t18u, 2026-11-23).
//
// Same rule as the chess fence (lib/chessFence.js): no new deposits, because this
// table is not a finished covenant for other wallets' KAS. Coins that already exist
// keep their exits (moves, claims, payouts); only new deposits are refused here.
// Nothing here signs, fetches or sends KAS.

export const UNSAFE_TTT_FENCED = true;

export const TTT_FENCE_NOTE = 'Covex takes no KAS into this grid script. It is not a finished covenant for deposits, so a deposit could be lost.';

export class TttFenceError extends Error {
  constructor(where = '') {
    super(TTT_FENCE_NOTE);
    this.name = 'TttFenceError';
    this.where = String(where || '');
    this.fenced = true;
  }
}

/** Throws for every new deposit into the unfinished grid script. */
export function refuseTttFunding(where = '') {
  throw new TttFenceError(where);
}

export const UNSAFE_TTT_KINDS = Object.freeze(['tictactoe_grid']);

/** True for a covenant record that is the unfinished grid script. */
export function isUnsafeTttCovenant(row) {
  if (!row || typeof row !== 'object') return false;
  const kind = String(row.redeem_kind || row.redeemKind || row.kind || '').toLowerCase();
  return UNSAFE_TTT_KINDS.includes(kind);
}

const UNSAFE_SOURCE = /\bcontract\s+TicTacToe(?:Grid|Hall|Game)?\s*\(/;

/** The refusal for a compiled source that declares a TicTacToe contract, else ''. */
export function tttSourceRefusal(source) {
  const text = String(source || '').replace(/\/\/[^\n]*/g, '');
  return UNSAFE_SOURCE.test(text) ? TTT_FENCE_NOTE : '';
}
