import { safeUint } from './exactUint.js';
// Live numbers for a covenant website. Kaspa targets ten blocks a second, so a
// displayed DAA, CSV age, or remaining-block count is a tracker, not a snapshot.

export const KASPA_BLOCKS_PER_SEC = 10;

export function csvBlocksFromCovenant(covenant, profile) {
  const kind = String(covenant?.redeem_kind || '');
  const rcsv = kind.match(/^rcsv:(\d+)(?::|$)/i);
  if (rcsv) return safeUint(rcsv[1]) || null;
  const n = safeUint(profile?.params?.blocks);
  return Number.isFinite(n) && n > 0 ? n : null;
}

export function lockDaaFromCovenant(covenant, profile) {
  const kind = String(covenant?.redeem_kind || '');
  const tl = kind.match(/^timelock:(\d+)(?::|$)/i);
  if (tl) return safeUint(tl[1]) || null;
  const n = safeUint(profile?.params?.lockDaa);
  return Number.isFinite(n) && n > 0 ? n : null;
}

export function projectedTipDaa(nowDaa, fetchedAtMs, atMs = Date.now(), capMs = 12000) {
  if (!Number.isFinite(nowDaa) || nowDaa <= 0 || !Number.isFinite(fetchedAtMs)) return null;
  const elapsed = Math.min(Math.max(0, atMs - fetchedAtMs), capMs);
  return nowDaa + Math.floor((elapsed / 1000) * KASPA_BLOCKS_PER_SEC);
}

export function csvProgress({ tipDaa, utxoDaa, csvBlocks }) {
  const tip = safeUint(tipDaa) || null;
  const born = safeUint(utxoDaa) || null;
  const need = safeUint(csvBlocks);
  if (!Number.isFinite(need) || need <= 0) return null;
  if (!Number.isFinite(tip) || !Number.isFinite(born) || tip < born) {
    return { kind: 'relative', need, aged: null, remaining: null, elapsed: false, pct: null };
  }
  const aged = Math.max(0, tip - born);
  const remaining = Math.max(0, need - aged);
  return {
    kind: 'relative',
    need,
    aged,
    remaining,
    elapsed: remaining === 0,
    pct: Math.min(100, Math.max(0, Math.round((aged / need) * 100))),
  };
}

export function absoluteProgress({ tipDaa, lockDaa, deployedDaa }) {
  const tip = safeUint(tipDaa) || null;
  const target = safeUint(lockDaa);
  if (!Number.isFinite(target) || target <= 0) return null;
  const remaining = Number.isFinite(tip) ? Math.max(0, target - tip) : null;
  const start = safeUint(deployedDaa) || null;
  const span = Number.isFinite(start) && target > start ? target - start : null;
  const pct = span && Number.isFinite(tip)
    ? Math.min(100, Math.max(0, Math.round(((tip - start) / span) * 100)))
    : null;
  return {
    kind: 'absolute',
    need: target,
    aged: null,
    remaining,
    elapsed: remaining === 0,
    pct,
  };
}

export function secondsForBlocks(blocks) {
  const n = Number(blocks);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.max(1, Math.round(n / KASPA_BLOCKS_PER_SEC));
}

const REFUND_AGE_KINDS = new Set([
  'conditional_outcome',
  'escrow_bound',
  'conditional_pool',
  'parimutuel_bid',
]);

function blockCount(n) {
  return Math.round(n).toLocaleString('en-US');
}

export function refundAgeBlocks(profile) {
  if (!profile || !REFUND_AGE_KINDS.has(profile.kind)) return null;
  const n = Number(profile.params && profile.params.minSequence);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function readRedeemBytes(redeemHex) {
  const hex = String(redeemHex || '').trim().toLowerCase();
  if (!hex || hex.length % 2 || !/^[0-9a-f]*$/.test(hex)) return null;
  const raw = new Uint8Array(hex.length / 2);
  for (let i = 0; i < raw.length; i += 1) raw[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return raw;
}

function u32le(data) {
  return data[0] + data[1] * 256 + data[2] * 65536 + data[3] * 16777216;
}

/**
 * Absolute lock times written as push, dup, zero, range, within, verify, CLTV.
 * A plain push-then-CLTV timelock does not match, so this does not restate that bar.
 */
export function cltvScoresFromRedeem(redeemHex) {
  const raw = readRedeemBytes(redeemHex);
  if (!raw) return [];
  const scores = [];
  let i = 0;
  while (i < raw.length) {
    const op = raw[i];
    if (op >= 1 && op <= 75) {
      if (i + 1 + op > raw.length) break;
      if (op === 4 && raw[i + 5] === 0x76 && raw[i + 6] === 0x00) {
        const push = raw[i + 7];
        const tail = i + 8 + push;
        if (push >= 1 && push <= 75 && tail + 2 < raw.length
          && raw[tail] === 0xa5 && raw[tail + 1] === 0x69 && raw[tail + 2] === 0xb0) {
          const n = u32le(raw.subarray(i + 1, i + 5));
          if (n > 0) scores.push(n);
        }
      }
      i += 1 + op;
      continue;
    }
    if (op === 0x4c && i + 1 < raw.length) {
      i += 2 + raw[i + 1];
      continue;
    }
    if (op === 0x4d && i + 2 < raw.length) {
      i += 3 + (raw[i + 1] | (raw[i + 2] << 8));
      continue;
    }
    if (op === 0x4e && i + 4 < raw.length) {
      const len = raw[i + 1] + raw[i + 2] * 256 + raw[i + 3] * 65536 + raw[i + 4] * 16777216;
      i += 5 + len;
      continue;
    }
    i += 1;
  }
  return [...new Set(scores)].sort((a, b) => a - b);
}

function joinScores(list) {
  const parts = list.map((n) => `DAA ${blockCount(n)}`);
  if (parts.length === 1) return parts[0];
  if (parts.length === 2) return `${parts[0]} and ${parts[1]}`;
  return `${parts.slice(0, -1).join(', ')}, and ${parts[parts.length - 1]}`;
}

/** Absolute CLTV scores the bytes check. Remaining counts need a live tip. */
export function absoluteLockTimeNote({ scores, tipDaa } = {}) {
  const list = [...new Set((Array.isArray(scores) ? scores : [])
    .map((n) => Number(n))
    .filter((n) => Number.isSafeInteger(n) && n > 0))].sort((a, b) => a - b);
  if (!list.length) return '';
  const plural = list.length === 1 ? 'that score' : 'those scores';
  let note = `This script opens this lock. It checks absolute lock time at ${joinScores(list)}.`;
  const tip = safeUint(tipDaa) || null;
  if (!Number.isFinite(tip) || tip <= 0) return note;
  const pending = list.filter((n) => n > tip);
  const reached = list.filter((n) => n <= tip);
  if (!pending.length) return `${note} The tip has reached ${plural}.`;
  const left = pending.map((n) => `${blockCount(n - tip)} blocks are still left before DAA ${blockCount(n)}.`);
  if (!reached.length) return `${note} The tip has not reached ${plural}. ${left.join(' ')}`;
  const reachedText = reached.map((n) => `DAA ${blockCount(n)}`).join(', ');
  return `${note} The tip has reached ${reachedText}. ${left.join(' ')}`;
}

/** Refund-path age only. The other paths do not wait. A weaker confidence gets no number. */
export function refundPathAgeNote({ kind, confidence, minSequence, tipDaa, utxoDaa } = {}) {
  if (confidence !== 'verified' || !REFUND_AGE_KINDS.has(kind)) return '';
  const need = safeUint(minSequence);
  if (!Number.isFinite(need) || need <= 0) return '';
  let note = `The refund path waits ${blockCount(need)} blocks of coin age. The other paths do not wait.`;
  const tip = safeUint(tipDaa) || null;
  const born = safeUint(utxoDaa) || null;
  if (!Number.isFinite(tip) || !Number.isFinite(born) || tip <= 0 || born <= 0 || tip < born) return note;
  const aged = tip - born;
  const left = need - aged;
  if (left <= 0) return `${note} The selected coin has aged enough for the refund path.`;
  return `${note} The selected coin has aged ${blockCount(aged)} of those blocks. ${blockCount(left)} blocks are still left on the refund path.`;
}
