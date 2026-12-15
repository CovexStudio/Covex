// Fence for the unsafe chess scripts (owner t15u to t18u, 2026-11-23).
//
// The ply machine in lib/chessMachine.js checks the mover's signature, the amount and the
// state length, but never what the new state says, so a modified page can rewrite the seat
// keys, the clocks or the deposit field. covenant/chess/ChessMatch.sil checks output values
// only, never where they go. The chess event script (zk_chess_event) has no live winner path.
// None of them may take KAS. Coins that already exist keep their exits (moves, flags,
// payouts, refunds); only new deposits are refused here.
//
// Full chess returns only as a covenant family that checks every move, the clock and a payout
// bound to the two player keys, built in Studio from a funded covenant
// (docs-drafts/CHESS_DESIGN.md). Do not lift this fence for any of the scripts below.
// Nothing here signs, fetches or sends KAS.

export const UNSAFE_CHESS_FENCED = true;

export const CHESS_FENCE_NOTE = 'Covex takes no KAS into this chess script. It does not check each new position or where the payout goes, so a deposit could be lost.';

export class ChessFenceError extends Error {
  constructor(where = '') {
    super(CHESS_FENCE_NOTE);
    this.name = 'ChessFenceError';
    this.where = String(where || '');
    this.fenced = true;
  }
}

/** Throws for every new deposit into an unsafe chess script. */
export function refuseChessFunding(where = '') {
  throw new ChessFenceError(where);
}

const STATE_LEN = 160;
const CODE_LEN = 1024;
// push(160 state) = 4c a0, push(1024 code) = 4d 00 04, then the same 1024 code bytes.
const STATE_PUSH = '4ca0';
const CODE_PUSH = '4d0004';

/** True when a redeem is the hand-assembled chess ply machine (any state). */
export function isChessPlyMachineRedeem(redeemHex) {
  const hex = String(redeemHex || '').trim().toLowerCase();
  const want = (STATE_PUSH.length + STATE_LEN * 2) + CODE_PUSH.length + CODE_LEN * 4;
  if (hex.length !== want || !/^[0-9a-f]+$/.test(hex)) return false;
  if (!hex.startsWith(STATE_PUSH)) return false;
  const at = STATE_PUSH.length + STATE_LEN * 2;
  if (hex.slice(at, at + CODE_PUSH.length) !== CODE_PUSH) return false;
  const code = hex.slice(at + CODE_PUSH.length, at + CODE_PUSH.length + CODE_LEN * 2);
  return code === hex.slice(at + CODE_PUSH.length + CODE_LEN * 2);
}

export const UNSAFE_CHESS_KINDS = Object.freeze(['chess_clock', 'zk_chess_event']);

/** True for a covenant record that is one of the unsafe chess scripts. */
export function isUnsafeChessCovenant(row) {
  if (!row || typeof row !== 'object') return false;
  const kind = String(row.redeem_kind || row.redeemKind || row.kind || '').toLowerCase();
  if (UNSAFE_CHESS_KINDS.includes(kind)) return true;
  return isChessPlyMachineRedeem(row.redeem_script_hex || row.redeemHex || row.redeem_hex || '');
}

const UNSAFE_SOURCE = /\bcontract\s+Chess(?:Match|Timeout)\s*\(/;

/** The refusal for a compiled source that declares ChessMatch or ChessTimeout, else ''. */
export function chessSourceRefusal(source) {
  const text = String(source || '').replace(/\/\/[^\n]*/g, '');
  return UNSAFE_SOURCE.test(text) ? CHESS_FENCE_NOTE : '';
}
