// DAA countdowns: remaining time held in covenant state as DAA, read against the coin's age.
// Kaspa runs about 10 blocks per second, so 600 DAA is one minute (6000 = 10 minutes,
// 18000 = 30 minutes). A script can prove a coin is at least N DAA old (sequence, this.ageDaa)
// and never that it is at most N old, so the deadline is enforced by a claim that the waiting
// side sends once the age passes the remaining time. The page sends it as soon as it is valid.
// Generic: any covenant with a remaining-time field can use this. Nothing here signs or sends.

import { getDaaRate } from './daa.js';

export const DAA_PER_SECOND = 10;
export const DAA_PER_MINUTE = 600;

/** Minutes to DAA (whole DAA). */
export function minutesToDaa(minutes) {
  const n = Number(minutes);
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.round(n * DAA_PER_MINUTE);
}

/** DAA to a m:ss or h:mm:ss text. */
export function daaToClockText(daa, rate = getDaaRate()) {
  const r = Number(rate) > 0 ? Number(rate) : getDaaRate();
  const total = Math.max(0, Math.floor(Number(daa) / r) || 0);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const ss = String(s).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}

/**
 * A running countdown. `remainingDaa` is the state field for the side whose time runs,
 * `coinDaa` the DAA score of the block that accepted the coin now holding the state, and
 * `nowDaa` the current virtual DAA score.
 * Returns { leftDaa, ageDaa, expired, claimableAtDaa }.
 */
export function countdown({ remainingDaa, coinDaa, nowDaa }) {
  const remaining = Math.max(0, Math.floor(Number(remainingDaa) || 0));
  const born = Math.floor(Number(coinDaa) || 0);
  const now = Math.floor(Number(nowDaa) || 0);
  const age = born > 0 && now >= born ? now - born : 0;
  return {
    ageDaa: age,
    leftDaa: Math.max(0, remaining - age),
    expired: born > 0 && age >= remaining,
    claimableAtDaa: born > 0 ? born + remaining : 0,
  };
}

/**
 * Whether the page should send the timeout claim now. It waits `marginDaa` past the deadline
 * so the sequence lock is already mature in the block that takes the claim, and it never
 * sends twice for the same coin.
 */
export function shouldSendTimeoutClaim({ remainingDaa, coinDaa, nowDaa, marginDaa = 10, sentForCoin = '', coinId = '' }) {
  if (!coinId || sentForCoin === coinId) return false;
  const c = countdown({ remainingDaa, coinDaa, nowDaa });
  return c.expired && c.ageDaa >= Math.max(0, Math.floor(Number(remainingDaa) || 0)) + Math.max(0, Math.floor(Number(marginDaa) || 0));
}

/**
 * The time a mover charges itself on a move: the coin's age, capped below the remaining time.
 * The script checks this.ageDaa >= elapsed, so an honest page charges the full age.
 * Returns { ok, elapsedDaa, leftAfterDaa } or { ok: false, reason } when time has run out.
 */
export function chargeForMove({ remainingDaa, coinDaa, nowDaa }) {
  const c = countdown({ remainingDaa, coinDaa, nowDaa });
  if (c.expired) return { ok: false, reason: 'Time has run out for this side. The other side can claim.' };
  return { ok: true, elapsedDaa: c.ageDaa, leftAfterDaa: Math.max(0, Math.floor(Number(remainingDaa) || 0)) - c.ageDaa };
}
