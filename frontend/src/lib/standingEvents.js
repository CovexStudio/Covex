// Standing Explore doors. The address strings are pinned against pool10k in
// tests. Explorer must not import pool10k, because that module carries the draw script.

import { formatKasExact } from './format.js';
import { applyCreatorPlacement } from './eventOrder.js';
import { OUTCOME_STANDING } from './outcomePages.js';

export const DRAW_CREATOR_ADDRESS = 'kaspa:qzndvzfdmma2q9zce0fszuencaqpjlds5h09xngrhkj0qav92rtzswaygcmk4';
export const DRAW_POOL_ADDRESS = 'kaspa:pzwkcszs8qwkfztanr30850aegatuuysu5g6x4r5vn76v4suda8m6zrxc8w9c';
export const CHESS_EVENT_TX = '6fedfc58cd64d7147af887cd481958bd3f97c4be5d4f0d965ac944936e2f3779';

export const LOCK_PENDING = 'Reading the lock';

// A pubkey address (kaspa:q). A script-hash lock (kaspa:p) is the covenant, not the creator.
export function creatorWallet(address) {
  const raw = String(address || '').trim();
  if (raw.startsWith('kaspa:q')) return raw;
  return DRAW_CREATOR_ADDRESS;
}

// null until a live read succeeds. A failed or in-flight read must not become 0.
export function lockedKasFromBalance(row) {
  if (!row || row.status !== 'ok') return null;
  const kas = Number(row.kas);
  return Number.isFinite(kas) ? kas : null;
}

export function lockedValueFoot(kas) {
  if (kas == null || !Number.isFinite(Number(kas))) return LOCK_PENDING;
  return `${formatKasExact(kas)} KAS`;
}

// Three standing doors. Tier words come only from a live paid-status stamp.
// Open a prediction has no covenant, so its lock is a known 0.
export function standingEventRows({
  drawBalance,
  chessCreator,
  chessLockedKas,
  outcomeBalances = {},
  placementByAddress,
} = {}) {
  const drawLocked = lockedKasFromBalance(drawBalance);
  const chessKnown = chessLockedKas != null && Number.isFinite(Number(chessLockedKas));
  const chessKas = chessKnown ? Number(chessLockedKas) : null;
  const rows = [
    {
      kind: 'standing',
      id: 'standing-draw',
      creator_address: DRAW_CREATOR_ADDRESS,
      locked_kas: drawLocked,
      tvl_kas: drawLocked == null ? 0 : drawLocked,
    },
    {
      kind: 'standing',
      id: 'standing-chess',
      creator_address: creatorWallet(chessCreator),
      locked_kas: chessKas,
      tvl_kas: chessKas == null ? 0 : chessKas,
    },
    {
      kind: 'standing',
      id: 'standing-tictactoe',
      creator_address: DRAW_CREATOR_ADDRESS,
      locked_kas: 0,
      tvl_kas: 0,
    },
    {
      kind: 'standing',
      id: 'standing-open',
      creator_address: DRAW_CREATOR_ADDRESS,
      locked_kas: 0,
      tvl_kas: 0,
    },
    ...OUTCOME_STANDING.map((page) => {
      const locked = lockedKasFromBalance(outcomeBalances[page.address]);
      return {
        kind: 'standing',
        id: page.id,
        creator_address: DRAW_CREATOR_ADDRESS,
        locked_kas: locked,
        tvl_kas: locked == null ? 0 : locked,
      };
    }),
  ];
  return rows.map((row) => applyCreatorPlacement(row, placementByAddress));
}
