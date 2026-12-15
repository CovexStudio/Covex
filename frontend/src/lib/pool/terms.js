// Terms for a two-outcome pool. A receipt records the booking. The pools page
// compiles the shared script from the frozen public list and locks the coins.

import { blake2b } from '@noble/hashes/blake2b';
import { settleSompi } from './script.js';

export const IMMEDIATE_DEADLINE_DAA = 9_000_000_000;
export const MAX_POSITIONS = 8;
export const NOT_COMPILED = 'A receipt records the booking. It does not lock KAS. Freeze the position list on the pool page, then lock each coin.';

const UNIT = 100_000_000n;

function hex32(value) {
  const text = String(value || '').trim().toLowerCase().replace(/^0x/, '');
  return /^[0-9a-f]{64}$/.test(text) ? text : '';
}

function toUnit(n) {
  return BigInt(Math.round(Number(n) * Number(UNIT)));
}

function fromUnit(n) {
  return Number(n) / Number(UNIT);
}

export function termsFromReceipt(raw) {
  const data = typeof raw === 'string' ? JSON.parse(raw) : raw;
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new Error('The receipt is not a JSON object.');
  }
  const requestId = hex32(data.request_id || data.requestId);
  if (!requestId) throw new Error('The receipt needs a 64-character request id.');
  const outcomes = Array.isArray(data.outcomes)
    ? data.outcomes.map((item) => String(item || '').trim()).filter(Boolean)
    : [];
  if (outcomes.length !== 2) throw new Error('The pool needs exactly two outcomes.');
  const hashes = Array.isArray(data.hashlocks) ? data.hashlocks.map(hex32).filter(Boolean) : [];
  if (hashes.length !== 2) throw new Error('The receipt needs the two published hashes.');
  if (hashes[0] === hashes[1]) throw new Error('The two outcome hashes are the same.');
  const deadline = Number(data.deadline_daa);
  if (!Number.isSafeInteger(deadline) || deadline <= 0 || deadline === IMMEDIATE_DEADLINE_DAA) {
    throw new Error('Schedule the resolution first. An immediate request has no deadline the pool can refund against.');
  }
  return {
    kind: 'two_outcome_pool',
    version: 1,
    requestId,
    question: String(data.question || '').trim(),
    outcomes,
    hashes,
    deadlineDaa: deadline,
    feeBps: 200,
    cushionBps: 5000,
    operatorBps: 2500,
    treasuryBps: 2500,
    maxPositions: MAX_POSITIONS,
    deployable: false,
    reason: NOT_COMPILED,
  };
}

function bps(value, fallback) {
  const n = Number(value ?? fallback);
  if (!Number.isInteger(n) || n < 0 || n > 10000) throw new Error('A rate is a whole number of basis points from 0 to 10000.');
  return n;
}

export function poolRates(rates = {}) {
  const feeBps = bps(rates.feeBps, 200);
  const cushionBps = bps(rates.cushionBps, 5000);
  const operatorBps = bps(rates.operatorBps, 2500);
  const treasuryBps = bps(rates.treasuryBps, 2500);
  if (feeBps > 1000) throw new Error('The fee is at most 10 percent.');
  if (cushionBps + operatorBps + treasuryBps !== 10000) {
    throw new Error('The extra-amount split must add up to 100 percent.');
  }
  return { feeBps, cushionBps, operatorBps, treasuryBps };
}

/**
 * positions: { side: 0|1, stake, extra|max }
 * Amounts are in KAS. The sompi function in script.js is the one the redeem
 * script bakes. This wrapper only changes the unit.
 */
export function settlePool(positions, winningSide, rates = {}) {
  if (winningSide !== 0 && winningSide !== 1) throw new Error('The resolving side must be 0 or 1.');
  const split = poolRates(rates);
  const rows = (Array.isArray(positions) ? positions : []).map((row) => {
    if (row.side !== 0 && row.side !== 1) throw new Error('Each position names side 0 or side 1.');
    const stake = Number(row.stake);
    const extra = Number(row.extra ?? row.max ?? 0);
    if (!(stake >= 0) || !(extra >= 0)) throw new Error('Amount and the extra amount must be zero or more.');
    if (extra > 0 && !(stake > 0)) throw new Error('The extra amount needs an amount on a side.');
    return { side: row.side, stake, max: extra, stakeU: toUnit(stake), extraU: toUnit(extra) };
  });
  const plan = settleSompi(rows.map((row) => ({
    side: row.side,
    stake: row.stakeU,
    extra: row.extraU,
  })), winningSide, {
    feeBps: split.feeBps,
    cushionBps: split.cushionBps,
    operatorBps: split.operatorBps,
    treasuryBps: split.treasuryBps,
  });
  return {
    total: fromUnit(plan.total),
    fee: fromUnit(plan.fee),
    lines: plan.lines.map((line, index) => ({
      side: rows[index].side,
      stake: rows[index].stake,
      max: rows[index].max,
      returned: fromUnit(line.returned),
      operator: fromUnit(line.operator),
      treasury: fromUnit(line.treasury),
    })),
    conserved: true,
    deployable: false,
  };
}

function hexToBytes(hex) {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i += 1) out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

function bytesToHex(bytes) {
  return [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** Which outcome a revealed secret selects. The chain check is blake2b(secret) == hash. */
export function outcomeForSecret(secretHex, hashes) {
  const secret = hex32(secretHex);
  if (!secret) throw new Error('The secret must be 32 bytes of hex.');
  const digest = bytesToHex(blake2b(hexToBytes(secret), { dkLen: 32 }));
  const side = (Array.isArray(hashes) ? hashes : []).findIndex((hash) => hex32(hash) === digest);
  if (side < 0) throw new Error('The secret does not match either outcome hash.');
  return side;
}

export function settlementForSecret(positions, hashes, secretHex, rates) {
  const side = outcomeForSecret(secretHex, hashes);
  return { side, plan: settlePool(positions, side, rates) };
}
