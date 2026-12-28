// raffleMath.js - pure helpers for the raffle site (, 2026-11-26).
// Every number comes from the chain listing (GET /events/templates). Nothing here decides:
// the raffle covenant on Kaspa draws the winner and pays it.
import { safeUint, uint64 } from '../../lib/exactUint.js';
import { claimPoint } from '../../lib/claim/claimOutput.js';
import { blake3 } from '@noble/hashes/blake3';
import { bytesToHex, hexToBytes } from '../../lib/platform/codec.js';
import { participantTag } from '../../lib/activityLibrary.js';
import { kasText } from '../../lib/covenantGames.js';
import { getDaaRate, DEFAULT_MEASURED_DAA_PER_SECOND } from '../../lib/daa.js';

/** Starting measured rate. Live countdowns use getDaaRate() so they match the UTC line. */
export const DAA_PER_SECOND = DEFAULT_MEASURED_DAA_PER_SECOND;
export const RECEIPT_SOMPI = 50000000;
export const SOMPI = 100000000;
export const MAX_BUY = 10000;
const MAX_TICKETS = 100000000;
const HEX32 = /^[a-f0-9]{64}$/;
const HEX_BYTES = /^(?:[a-f0-9]{2})+$/;
const within = (value, min, max) => {
  const n = safeUint(value);
  return n !== null && n >= min && n <= max ? n : null;
};

export function asHex(v) {
  if (Array.isArray(v)) return v.map((b) => Number(b).toString(16).padStart(2, '0')).join('');
  if (typeof v === 'string' && /^\d+(,\d+)+$/.test(v)) return asHex(v.split(','));
  return v ? String(v).toLowerCase() : '';
}

const num8 = (h) => {
  if (h === '0000000000000080') return NaN;
  const b = h.match(/../g).map((x) => parseInt(x, 16));
  const neg = b[7] & 0x80; b[7] &= 0x7f;
  let n = 0; for (let i = 7; i >= 0; i -= 1) n = n * 256 + b[i];
  return neg ? -n : n;
};

/** A ticket receipt redeem: 08 first 08 count 20 owner after the first opcode. */
export function ticketOf(receipt) {
  const h = typeof receipt?.redeem_hex === 'string' ? receipt.redeem_hex.toLowerCase() : '';
  if (h.length <= 104 || h.length > 200000 || !h.startsWith('6b') || !HEX_BYTES.test(h)) return null;
  if (h.slice(2, 4) !== '08' || h.slice(20, 22) !== '08' || h.slice(38, 40) !== '20') return null;
  const first = within(num8(h.slice(4, 20)), 0, MAX_TICKETS - 1);
  const count = within(num8(h.slice(22, 38)), 1, MAX_BUY);
  if (first === null || !count || first + count > MAX_TICKETS) return null;
  return { first, count, owner: h.slice(40, 104), receipt };
}

export function kas(sompi) {
  return kasText(sompi) || 'Unavailable';
}

export const PHASE = {
  0: 'New ticket sales closed',
  1: 'Waiting for a signed price round',
  2: 'Price round in. Anyone may swap in an earlier round until it is final',
  3: 'Round final. Waiting for the secret reveal',
  4: 'Winner drawn. Payout pending',
  5: 'Winner paid',
  6: 'Refunds open. Check each receipt for a return',
};

// SilverScript encodes each template part length in eight little-endian
// bytes. The 51-byte ticket state between the two parts varies per purchase.
export function receiptTemplate(redeemHex) {
  if (typeof redeemHex !== 'string' || redeemHex.length <= 104 || redeemHex.length > 200000 ||
      !redeemHex.startsWith('6b') || !HEX_BYTES.test(redeemHex)) return null;
  const suffix = hexToBytes(redeemHex.slice(104));
  const parts = new Uint8Array(17 + suffix.length);
  parts[0] = 1;
  parts[8] = 0x6b;
  new DataView(parts.buffer).setBigUint64(9, BigInt(suffix.length), true);
  parts.set(suffix,17);
  return bytesToHex(blake3(parts));
}

/** Raffle facts from one listing row. */
export function raffleFacts(row) {
  const st = row?.state || {};
  const cv = row?.ctor_values || {};
  const ticket = within(cv.ticket, SOMPI, 10000000000000);
  const tickets = within(st.tickets, 0, MAX_TICKETS);
  const feeBps = within(cv.fee_bps, 100, 200);
  const money = ticket && tickets !== null ? uint64(BigInt(tickets) * BigInt(ticket)) : null;
  // The pay branch multiplies in a signed 64-bit script integer before
  // dividing. Refunds use the ticket principal without that multiplication.
  const product = money !== null && feeBps ? money * BigInt(feeBps) : null;
  const payoutOverflow = product !== null && product > 0x7fffffffffffffffn;
  const fee = product === null || payoutOverflow ? null : product / 10000n;
  const phase = within(st.phase, 0, 6);
  const template = asHex(st.receipt_template);
  const tks = receiptTickets(row?.receipts, row?.covenant_id, null, template);
  const consistent = sameTerms(st, { ticket, feeBps, closeDaa: safeUint(cv.close_daa) });
  const win = tickets && (phase === 4 || phase === 5) ? within(st.win, 0, tickets - 1) : null;
  const winner = win == null ? null : tks.find((t) => t.first <= win && win < t.first + t.count) || null;
  const buyers = new Set(tks.map((t) => t.owner)).size;
  return {
    feeBps, vault: asHex(cv.init_fee_vault),
    phase, ticket, tickets, money, fee, template, payoutOverflow, consistent, prize: !consistent || fee === null ? null : money - fee, receipts: safeUint(st.receipts), win, winner, buyers, tks,
    closeDaa: safeUint(cv.close_daa), resolveTs: Number(cv.resolve_ts || 0), revealDaa: Number(cv.reveal_daa || 0),
    owner: asHex(cv.init_owner), commit: asHex(cv.commit), entropy: asHex(st.entropy), roundHash: asHex(st.round_hash),
    propTs: Number(st.prop_ts || 0), value: uint64(row?.current_coin?.value_sompi),
  };
}

// Newer templates also store immutable terms in the state. Earlier
// versions use constructor fields only. When present both must agree.
export function sameTerms(state, facts) {
  return state !== null && typeof state === 'object' && [['ticket_units', facts.ticket], ['event_fee_bps', facts.feeBps], ['close_at', facts.closeDaa]]
    .every(([key,expected]) => !(key in state) || safeUint(state[key]) === expected);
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

// The index includes only the stubs it could check and can be incomplete.
// Never interpret an absent stub as proof of a payout or a missing purchase.
export function receiptTickets(rows, covenantId, signer, template) {
  if (!Array.isArray(rows) || !HEX32.test(covenantId) || (!signer && !HEX32.test(template))) return [];
  const tickets = new Map();
  for (const receipt of rows) {
    const point = claimPoint(receipt);
    if (!point || (receipt.network != null && receipt.network !== 'mainnet') ||
        (receipt.kind != null && receipt.kind !== 'raffle') ||
        (receipt.covenant_id != null && receipt.covenant_id !== covenantId) ||
        safeUint(receipt.value_sompi) !== RECEIPT_SOMPI) continue;
    const decoded = ticketOf(receipt);
    if (!decoded || (signer && decoded.owner !== signer) ||
        (receipt.participant != null && receipt.participant !== participantTag(decoded.owner))) continue;
    const matches = HEX32.test(template) && receiptTemplate(receipt.redeem_hex) === template;
    if (!matches && !signer) continue;
    decoded.matches = matches;
    decoded.receipt = {...receipt, ...point};
    const key = point.tx_id + ':' + point.index;
    const prior = tickets.get(key);
    if (!tickets.has(key)) tickets.set(key, decoded);
    else if (prior?.receipt.redeem_hex !== receipt.redeem_hex) tickets.set(key, null);
  }
  return [...tickets.values()].filter(Boolean);
}

export function hasTicketTerms(facts) {
  return !!facts?.consistent && facts.phase != null && (facts.prize !== null ||
    (facts.phase === 6 && facts.money !== null && facts.feeBps !== null));
}

export function ticketBalance(row, facts, daa) {
  const coin = row?.current_coin;
  if (!safeUint(daa) || !claimPoint(coin) || !HEX32.test(row.covenant_id) ||
      (row.network != null && row.network !== 'mainnet') ||
      (coin.network != null && coin.network !== 'mainnet') ||
      (coin.covenant_id != null && coin.covenant_id !== row.covenant_id) ||
      coin.unspent_from || !sameTerms(row.state, facts)) return 'unavailable';
  if (coin.unspent === false) return 'spent';
  if (coin.unspent !== true || !facts.value || facts.phase == null || !hasTicketTerms(facts) ||
      (row.phase != null && safeUint(row.phase) !== facts.phase) ||
      (coin.redeem_hex != null && coin.redeem_hex !== row.redeem_hex) ||
      (row.state.owner != null && asHex(row.state.owner) !== facts.owner) ||
      (row.state.fee_vault != null && asHex(row.state.fee_vault) !== facts.vault) ||
      (facts.phase === 5 ? facts.value < facts.fee : facts.value < facts.money) ||
      ((facts.phase === 4 || facts.phase === 5) && (facts.tickets < 2 || facts.win === null)) ||
      (facts.phase === 5 && facts.winner)) return 'unavailable';
  if (facts.receipts != null && (facts.tks.length > facts.receipts || facts.receipts > facts.tickets ||
      (facts.phase !== 5 && facts.tickets > facts.receipts * MAX_BUY))) return 'unavailable';
  const ranges = [...facts.tks].sort((a,b) => a.first - b.first);
  let outstanding = 0;
  for (const [i,t] of ranges.entries()) {
    // Returns reduce the remaining count but never renumber later stubs.
    if (i && t.first < ranges[i-1].first + ranges[i-1].count) return 'unavailable';
    if (facts.phase !== 6 && t.first + t.count > facts.tickets) return 'unavailable';
    outstanding += t.count;
  }
  return outstanding <= facts.tickets ? 'current' : 'unavailable';
}

// The two legacy contracts deduct at most 5,000,000 sompi from the
// recipient output. A range is a contract limit, never a settlement receipt.
export function stubReturn(facts, ticket) {
  if (!ticket || !hasTicketTerms(facts) || !facts.receipts || ticket.count > facts.tickets) return null;
  const wins = facts.win != null && ticket.first <= facts.win && facts.win < ticket.first + ticket.count;
  let gross = BigInt(RECEIPT_SOMPI);
  if (facts.phase === 6) gross += BigInt(ticket.count) * BigInt(facts.ticket);
  else if (facts.phase === 4 && wins) gross += facts.prize;
  else if (facts.phase !== 5 || facts.win == null || wins) return null;
  return {gross, minimum:gross - 5000000n};
}

// Export only the paired public outpoints and scripts. Local notes, account
// tags, wallet details and application state must stay on the device.
export function stubRecord(row, stub) {
  const coin = row?.current_coin;
  const point = claimPoint(coin);
  const ticket = claimPoint(stub);
  const value = uint64(coin?.value_sompi);
  if (!point || !ticket || !value || !HEX32.test(row.covenant_id) ||
      (point.tx_id === ticket.tx_id && point.index === ticket.index) ||
      [row,coin,stub].some(r => (r.network != null && r.network !== 'mainnet') ||
        (r.kind != null && r.kind !== 'raffle') || (r.covenant_id != null && r.covenant_id !== row.covenant_id)) ||
      safeUint(stub.value_sompi) !== RECEIPT_SOMPI || !ticketOf(stub) ||
      typeof row.redeem_hex !== 'string' || !HEX_BYTES.test(row.redeem_hex) ||
      (coin.redeem_hex != null && coin.redeem_hex !== row.redeem_hex) ||
      receiptTemplate(stub.redeem_hex) !== asHex(row.state?.receipt_template)) return null;
  return {
    version:1, network:'mainnet', kind:'raffle', covenant_id:row.covenant_id,
    event:{...point,redeem_hex:row.redeem_hex,value_sompi:String(value)},
    stub:{...ticket,redeem_hex:stub.redeem_hex,value_sompi:String(RECEIPT_SOMPI)},
  };
}
