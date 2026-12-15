// raffleMath.js - pure helpers for the raffle site (grokbot3, owner t70u, 2026-11-26).
// Every number comes from the chain listing (GET /events/templates). Nothing here decides:
// the raffle covenant on Kaspa draws the winner and pays it.
import { getDaaRate, DEFAULT_MEASURED_DAA_PER_SECOND } from '../../lib/daa.js';

/** Starting measured rate. Live countdowns use getDaaRate() so they match the UTC line. */
export const DAA_PER_SECOND = DEFAULT_MEASURED_DAA_PER_SECOND;
export const RECEIPT_SOMPI = 50000000;
export const BUY_FEE_SOMPI = 3500000;
export const SOMPI = 100000000;

export function asHex(v) {
  if (Array.isArray(v)) return v.map((b) => Number(b).toString(16).padStart(2, '0')).join('');
  if (typeof v === 'string' && /^\d+(,\d+)+$/.test(v)) return asHex(v.split(','));
  return v ? String(v).toLowerCase() : '';
}

const num8 = (h) => {
  const b = h.match(/../g).map((x) => parseInt(x, 16));
  const neg = b[7] & 0x80; b[7] &= 0x7f;
  let n = 0; for (let i = 7; i >= 0; i -= 1) n = n * 256 + b[i];
  return neg ? -n : n;
};

/** A ticket receipt redeem: 08 first 08 count 20 owner after the first opcode. */
export function ticketOf(receipt) {
  const h = String(receipt?.redeem_hex || '');
  if (h.slice(2, 4) !== '08' || h.slice(20, 22) !== '08' || h.slice(38, 40) !== '20') return null;
  return { first: num8(h.slice(4, 20)), count: num8(h.slice(22, 38)), owner: h.slice(40, 104), receipt };
}

export function kas(sompi, digits = 2) {
  const v = Number(sompi || 0) / SOMPI;
  return `${v.toLocaleString('en-US', { maximumFractionDigits: digits, minimumFractionDigits: v % 1 ? Math.min(digits, 2) : 0 })} KAS`;
}

export const PHASE = {
  0: 'Tickets on sale',
  1: 'Sales closed. Waiting for the signed price round',
  2: 'Price round in. Anyone may swap in an earlier round until it is final',
  3: 'Round final. Waiting for the secret reveal',
  4: 'Winner drawn. The payout is on its way',
  5: 'Winner paid',
  6: 'Refunds open. Every ticket goes back in full',
};

/** Raffle facts from one listing row. */
export function raffleFacts(row) {
  const st = row?.state || {};
  const cv = row?.ctor_values || {};
  const ticket = Number(cv.ticket || 0);
  const tickets = Number(st.tickets || 0);
  const money = tickets * ticket;
  const fee = Math.floor((money * Number(cv.fee_bps || 200)) / 10000);
  const phase = Number(st.phase ?? 0);
  const tks = (row?.receipts || []).map(ticketOf).filter(Boolean);
  const win = phase >= 4 && phase !== 6 ? Number(st.win) : null;
  const winner = win == null ? null : tks.find((t) => t.first <= win && win < t.first + t.count) || null;
  const buyers = new Set(tks.map((t) => t.owner)).size;
  return {
    feeBps: Number(cv.fee_bps || 200), vault: asHex(cv.init_fee_vault),
    phase, ticket, tickets, money, fee, prize: money - fee, receipts: Number(st.receipts || 0), win, winner, buyers, tks,
    closeDaa: Number(cv.close_daa || 0), resolveTs: Number(cv.resolve_ts || 0), revealDaa: Number(cv.reveal_daa || 0),
    owner: asHex(cv.init_owner), commit: asHex(cv.commit), entropy: asHex(st.entropy), roundHash: asHex(st.round_hash),
    propTs: Number(st.prop_ts || 0), value: Number(row?.current_coin?.value_sompi || 0),
  };
}

/** A raffle whose draw falls on New Year's night is the New Years Raffle. */
export function raffleName(row) {
  const ts = Number(row?.ctor_values?.resolve_ts || 0);
  if (!ts) return 'Raffle';
  const d = new Date(ts * 1000);
  const m = d.getUTCMonth(); const day = d.getUTCDate();
  if ((m === 11 && day === 31) || (m === 0 && day === 1)) return 'New Years Raffle';
  return 'Raffle';
}

/** Seconds until sales close, from the listed DAA score at the measured rate. */
export function secondsToClose(f, daa) {
  if (!f.closeDaa || daa == null) return null;
  return Math.max(0, Math.floor((f.closeDaa - Number(daa)) / getDaaRate()));
}

export function splitTime(s) {
  const v = Math.max(0, Math.floor(s || 0));
  return { d: Math.floor(v / 86400), h: Math.floor((v % 86400) / 3600), m: Math.floor((v % 3600) / 60), s: v % 60 };
}

export function short(h, n = 6) { const s = asHex(h); return s.length > 2 * n ? `${s.slice(0, n)}…${s.slice(-4)}` : s; }

/** Greedy wallet coins for an amount: biggest first, at most 6 coins. */
export function coinsFor(coins, need, minChange = 20000000) {
  const sorted = [...(coins || [])].sort((a, b) => (b.amount > a.amount ? 1 : b.amount < a.amount ? -1 : 0));
  const exact = sorted.find((c) => c.amount === BigInt(need));
  if (exact) return [exact];
  const out = []; let sum = 0n;
  for (const c of sorted) {
    out.push(c); sum += c.amount;
    if (sum >= BigInt(need) + BigInt(minChange)) return out;
    if (out.length >= 6) break;
  }
  return null;
}
