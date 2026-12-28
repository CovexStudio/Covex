import { uint64 } from './exactUint.js';
import { exactKasFromSompi, legacyKasDecimal, lockedSompiFromKas } from './deployQuote.js';
import { claimPoint } from './claim/claimOutput.js';
// covenantGames.js - Explore "Covenant games" (/t20u, 2026-11-25).
//
// Pure helpers for the Explore section that lists the covenant templates Covex can open
// (chess tables, tic tac toe matches, KAS higher or lower, KAS nearest cent) and the
// instances the server found on chain. Every row comes from GET /events/templates, which
// lists only coins the node shows unspent with a covenant id. Nothing here invents a row,
// signs, or sends KAS.

import { covexStartState, isCovexKind } from './covexGames.js';

export const GAME_KINDS = Object.freeze([
  {
    key: 'chess',
    art: 'chessboard',
    title: 'Chess',
    kicker: 'Covenant game',
    lede: 'Two players, one deposit each, every move checked by the covenant on Kaspa.',
    rules: [
      'Colours are drawn at random on chain after a second player joins. Each player puts in the same game value.',
      'Clocks run on DAA. 10 minute and 30 minute tables.',
      'Capture the king to win. A player can also resign or run out of time. If both players agree to a draw, they split the payout after applicable fees.',
    ],
  },
  {
    key: 'price_event',
    art: 'needle',
    title: 'Higher or lower',
    kicker: 'KAS price event',
    lede: 'Pick a side of a price line. The side that is right shares the other side, and the wrong side keeps 25% of each deposit.',
    rules: [
      'A creator sets the line, for example 3 cents, and the time it closes.',
      'Deposits close at the close DAA. A signed KAS-USD price round settles it.',
      'The wrong side keeps 25% of each deposit back. If no round is proposed, everyone can take a refund.',
    ],
  },
  {
    key: 'pool_event',
    art: 'ranges',
    title: 'Price ranges',
    kicker: 'KAS price event',
    lede: 'Four pools, one for each KAS price range. The pool the price lands in shares the other three, and the others keep 25% of each deposit.',
    rules: [
      'A creator sets three prices, which make four ranges, and the time deposits close.',
      'A signed KAS-USD price round settles it. The script checks the signature itself.',
      'If the range that hit has no deposits, or no round is proposed, every deposit goes back in full.',
    ],
  },
  {
    key: 'guess_cent',
    art: 'digits',
    title: 'Nearest cent',
    kicker: 'KAS price event',
    lede: 'Guess the KAS price to the cent. The closest guess takes the game value when the round settles.',
    rules: [
      'Each guess is a deposit with a price in cents.',
      'Guesses close at the close DAA, 864000 DAA (about one day) after it is created by default.',
      'A signed KAS-USD price round sets the result. The closest guess is paid.',
    ],
  },
  {
    key: 'tic_match',
    art: 'marks',
    title: 'Tic tac toe',
    kicker: 'Covenant game',
    lede: 'One coin is one match. Join with the same amount and play every mark on chain.',
    rules: [
      'The opener funds the amount. A second player joins with the same amount.',
      'If the player to move stops, the other player can take the match after the play deadline.',
      'A draw returns both amounts minus the listed fee, each player paying half of it.',
    ],
  },
  {
    key: 'connect4',
    art: 'discs',
    title: 'Connect 4',
    kicker: 'Covenant game',
    lede: 'Drop discs, four in a row wins. Every disc, win, draw and timeout is checked by the covenant on Kaspa.',
    feeRange: [100, 200],
    rules: [
      'The opener sets a game value of at least 10 KAS and a move window. A second player joins with the same amount.',
      'If the player to move stops, anyone can end the game for the other player once the move window has passed.',
      'Four in a row wins the game value minus the fee. A full board is a draw: each player gets half, the fee stays.',
    ],
  },
  {
    key: 'checkers',
    art: 'checkers',
    title: 'Checkers',
    kicker: 'Covenant game',
    lede: 'Classic 8 by 8 checkers with forced captures, multi jumps and kings, played move by move on Kaspa.',
    feeRange: [100, 200],
    rules: [
      'Colours and who moves first are drawn at random on chain after a second player joins with the same game value.',
      'A capture must be taken. Anyone can prove a skipped capture on chain and the other player wins.',
      'Taking every piece, a resign or a missed move window ends the game. A draw by offer or 300 plies splits it, the fee stays.',
    ],
  },
  {
    key: 'dead_switch',
    art: 'pulse',
    title: "Dead man's switch",
    kicker: 'Covenant vault',
    lede: 'Lock KAS for someone you name. Check in to reset the clock; if you stop, anyone can pay your heir.',
    feeRange: [100, 200],
    rules: [
      'The holder picks an heir key and an interval in DAA (864000 is about a day). At least 20.1 KAS.',
      'Each check-in signed by the holder resets the clock and can change the interval or the heir.',
      'After the interval with no check-in anyone can send the coin to the heir; the holder can cancel any time before.',
    ],
  },
]);

export const DAY_DAA = 864000;
/** The opening coin of an event, in units of 0.01 KAS (0.2 KAS). */
export const EVENT_SEED_UNITS = 20;
/**
 * The opening coin for higher/lower and range events is EVENT_OPEN_SOMPI (audit
 * docs-drafts/PRICE_MARKET_STORAGE_MASS_AUDIT.md). It pays the keyless close, propose and finalize
 * steps (about 0.025 KAS each on chain, up to 0.05 KAS if someone burns the most the script allows), and
 * what is left of it stays in the covenant with the event fee for the last payout. That coin is a
 * covenant output (two storage units), so it must stay thick enough for the network to accept the last
 * payout under KIP-9 storage mass. At 0.3 KAS a griefer could burn it to nothing inside the window
 * (close, about 7 proposals, finalize) and the last fee payout would weigh over 1.8M, refused by the
 * node. At 1 KAS the worst reserve after full griefing is 0.55 KAS (about 35k mass). New events only:
 * a published script cannot change, and events already open keep the coin they opened with.
 */
export const EVENT_OPEN_SOMPI = 100000000;
/** Unix seconds when the network reaches a DAA score, at 10 DAA a second from now. */
export function unixAtDaa(daa, nowDaa, nowUnix = Math.floor(Date.now() / 1000)) {
  return Math.floor(nowUnix + Math.max(0, Number(daa) - Number(nowDaa)) / 10);
}

/** "2%" for 200 bps, "0.5%" for 50, "" when unknown. */
export function feePercent(bps) {
  const n = Number(bps);
  if (!Number.isFinite(n) || n < 0 || n > 5000 || !Number.isInteger(n)) return '';
  const pct = n / 100;
  return `${Number.isInteger(pct) ? pct : pct.toFixed(2).replace(/0+$/, '').replace(/\.$/, '')}%`;
}

/** Fee sentence for the detail and the terminal. */
export function feeSentence(fee) {
  if (!fee || (fee.default_bps == null && fee.fixed_bps == null)) return 'No listed fee.';
  const d = feePercent(fee.fixed_bps ?? fee.default_bps);
  if (!d) return 'No listed fee.';
  return `Fee ${d}. It stays in the covenant.`;
}

// A hall may group several generations of chess contracts. The default on
// an older table is not the fixed rate on a listed game (chess_tables.rs).
function chessFee(fee) {
  if (fee == null) return 'No listed fee.';
  const unavailable = 'Fee unavailable. Check the game details.';
  const rate = value => {
    if (typeof value !== 'number' && !(typeof value === 'string' && /^\d+$/.test(value))) return '';
    return feePercent(value);
  };
  const fixed = fee.fixed_bps != null;
  const percent = rate(fixed ? fee.fixed_bps : fee.default_bps);
  if (!percent) return unavailable;
  if (fee.listing != null && (!fixed || rate(fee.listing.fee_bps) !== percent)) return unavailable;
  if (!fixed) return `Default fee ${percent}. Check the rate on the game.`;
  if (percent === '0%') return 'Game fee 0%.';
  return fee.listing != null
    ? `Fee ${percent}. It goes to the event fee vault.`
    : `Game fee ${percent}.`;
}

export function gameFeeSentence(game) {
  if (game.key !== 'chess') return feeSentence(game.fee);
  if (!game.tables?.length) return chessFee(game.fee);
  const fees = new Set(game.tables.map(table => chessFee(table.fee)));
  return fees.size === 1 ? [...fees][0] : 'Check the fee on each game.';
}

function arr(v) {
  return Array.isArray(v) ? v : [];
}

/** Group the server templates into the four Explore cards, in GAME_KINDS order. */
export const TIC_MIN_SOMPI = 100000000; // 1 KAS
export const TIC_MAX_SOMPI = 10000000000000; // 100,000 KAS
export const GUESS_PIPS_GAS_SOMPI = 20000000; // 0.2 KAS step reserve
export const GUESS_STAKE_MIN_UNITS = 100; // 1 KAS
export const GUESS_STAKE_MAX_UNITS = 10000000; // 100,000 KAS
// KIP-9: the pay step keeps two percent of the pool as its own covenant coin, so a pool with one guess must be
// at least 5 KAS (fee coin 0.1 KAS, pay about 394,000 storage mass, limit 500,000).
export const GUESS_PAY_POOL_MIN_UNITS = 500;

export function groupTemplates(body) {
  const templates = arr(body?.templates);
  return GAME_KINDS.map((meta) => {
    // Batch v5: merge multi-pool guess_pips under the Nearest cent / Price guess Explore card so
    // there is one price-guess card while both legacy guess_cent and v5 guess_pips rows stay live.
    const own = meta.key === 'guess_cent'
      ? templates.filter((t) => t && (t.kind === 'guess_cent' || t.kind === 'guess_pips'))
      : templates.filter((t) => t && t.kind === meta.key);
    const waiting = [];
    const active = [];
    const finished = [];
    const legacy = [];
    for (const t of own) {
      const rowKind = t.kind || meta.key;
      // audit: guess_cent is closed and keeps its old fee rule, so its rows are shown only
      // as Legacy (their own pages still open), never in the lobby lists.
      if (rowKind === 'guess_cent') {
        for (const k of ['waiting', 'active', 'finished']) for (const row of arr(t.instances?.[k])) legacy.push({ ...row, table: t.title, kind: rowKind, legacy: true, legacy_from: k });
        continue;
      }
      for (const row of arr(t.instances?.finished)) finished.push({ ...row, table: t.title, kind: rowKind });
      for (const row of arr(t.instances?.waiting)) waiting.push({ ...row, table: t.title, kind: rowKind });
      for (const row of arr(t.instances?.active)) active.push({ ...row, table: t.title, kind: rowKind });
    }
    const pipsTpl = own.find((t) => t.kind === 'guess_pips' && t.create?.open) || own.find((t) => t.kind === 'guess_pips');
    const listed = (pipsTpl?.fee) || own.find((t) => t.fee)?.fee || null;
    const fee = listed && meta.feeRange ? { ...listed, min_bps: meta.feeRange[0], max_bps: meta.feeRange[1] } : listed;
    const create = own.filter((t) => t.kind !== 'guess_cent').map((t) => ({ title: t.title, kind: t.kind, template: t.template_hash || null, ...(t.create || {}) }));
    return {
      ...meta,
      installed: own.length > 0,
      tables: own,
      waiting,
      active,
      finished,
      legacy,
      fee,
      create,
      createOpen: create.some((c) => c.open),
    };
  });
}

export function kasText(sompi) {
  const n = uint64(sompi);
  if (n === null) return '';
  const whole = (n / 100000000n).toLocaleString('en-US');
  const frac = String(n % 100000000n).padStart(8, '0').replace(/0+$/, '');
  return whole + (frac ? '.' + frac : '') + ' KAS';
}

export function shortId(id) {
  const s = String(id || '');
  return s.length > 16 ? `${s.slice(0, 8)}...${s.slice(-6)}` : s;
}

/** A confirmed spent coin contributes zero. Unknown reads invalidate the subtotal. */
export function instanceLockedSompi(row) {
  const coin = row?.current_coin;
  if (!coin || typeof coin !== 'object' || coin.unspent_from) return null;
  if (coin.unspent === false) return 0n;
  // Legacy template rows omitted the flag. An explicit null means a failed read.
  if ('unspent' in coin && coin.unspent !== true) return null;
  return uint64(coin.value_sompi);
}

function summarySompi(table) {
  if (Object.hasOwn(table, 'tvl_sompi')) return uint64(table.tvl_sompi);
  const kas = table.tvl_kas;
  return lockedSompiFromKas(typeof kas === 'number' ? legacyKasDecimal(kas) : kas);
}

function liveTableSompi(table, rows, seen) {
  if (!table || typeof table !== 'object') return null;
  if (rows === undefined) return summarySompi(table);
  if (!rows || typeof rows !== 'object') return null;
  if (!('waiting' in rows) && !('active' in rows)) return summarySompi(table);
  const { waiting, active } = rows;
  if (!Array.isArray(waiting) || !Array.isArray(active)) return null;
  if (!waiting.length && !active.length && ('tvl_sompi' in table || 'tvl_kas' in table)) {
    return summarySompi(table);
  }
  let sum = 0n;
  for (const group of [waiting, active]) for (const row of group) {
    const value = instanceLockedSompi(row);
    if (value === null) return null;
    const coin = row.current_coin;
    // Older rows can lack a reference. Never infer index zero from a partial one.
    if ('tx_id' in coin || 'txid' in coin || 'index' in coin || 'outpoint_index' in coin) {
      const point = claimPoint(coin);
      if (!point) return null;
      const key = point.tx_id + ':' + point.index;
      if (seen.has(key)) {
        if (seen.get(key) !== value) return null;
        continue;
      }
      seen.set(key, value);
    }
    sum += value;
  }
  return uint64(sum);
}

/** Prefer actual waiting and in-play outputs to approximate KAS summaries.
 * Rows from the closed guess_cent template belong to the separate Legacy list. */
export function gameLiveTvlSompi(game) {
  if (!game || typeof game !== 'object' ||
      ('tables' in game && !Array.isArray(game.tables))) return null;
  const seen = new Map();
  if (!game.tables?.length) return liveTableSompi(game, game, seen);
  let total = 0n;
  for (const table of game.tables) {
    if (table?.kind === 'guess_cent') continue;
    const value = liveTableSompi(table, table?.instances, seen);
    if (value === null) return null;
    total += value;
  }
  return uint64(total);
}

/** Preserve the legacy number only when it round-trips to the same sompi. */
export function gameLiveTvlKas(game) {
  const total = gameLiveTvlSompi(game);
  if (total === null) return null;
  const text = exactKasFromSompi(total);
  const legacy = Number(text);
  return lockedSompiFromKas(legacyKasDecimal(legacy)) === total ? legacy : text;
}

/** Newest instance timestamp on a grouped event, used only as a sort tie-break. */
export function gameNewestTimestamp(game) {
  const rows = [...(game?.waiting || []), ...(game?.active || []), ...(game?.finished || [])];
  let best = 0;
  for (const r of rows) {
    const ts = Number(r.timestamp || r.created_at || r.current_coin?.timestamp || 0);
    if (Number.isFinite(ts) && ts > best) best = ts;
  }
  return best;
}

/** One listed instance as plain text. Values come only from the server row. */
export function instanceText(row) {
  if (!row) return '';
  const current = Object.hasOwn(row, 'current_coin');
  const value = current ? instanceLockedSompi(row) : row.deposit_sompi;
  const parts = [];
  if (row.table && row.kind === 'chess') parts.push(row.table);
  const v = kasText(value);
  if (current && row.current_coin?.unspent === false) parts.push('coin spent');
  else if (current) parts.push(v ? `game value ${v}` : 'game value unavailable');
  else if (v) parts.push(`deposit ${v}`);
  else parts.push('game value unavailable');
  const f = feePercent(row.fee_bps);
  if (f) parts.push(`fee ${f}`);
  return parts.join(', ');
}

// ── Create ─────────────────────────────────────────────────────────────────────

function intIn(v, lo, hi) {
  const n = Number(v);
  return Number.isInteger(n) && n >= lo && n <= hi ? n : null;
}

/** Percent text ("2", "0.5") to bps, or null outside 0..50. */
export function percentToBps(text) {
  const t = String(text ?? '').trim();
  if (!/^\d{1,2}(\.\d{1,2})?$/.test(t)) return null;
  const [whole, fraction = ''] = t.split('.');
  const bps = Number(whole + fraction.padEnd(2, '0'));
  return bps >= 0 && bps <= 5000 ? bps : null;
}

/** KAS text to sompi (integer), or null. */
export function kasToSompi(text) {
  const t = String(text ?? '').trim();
  if (!/^\d{1,9}(\.\d{1,8})?$/.test(t)) return null;
  const [w, f = ''] = t.split('.');
  const s = BigInt(w) * 100000000n + BigInt((f + '00000000').slice(0, 8));
  return s > 0n && s <= 9007199254740991n ? Number(s) : null;
}

/** USD text ("0.03") to an e8 integer line, or null. */
export function usdToE8(text) {
  const t = String(text ?? '').trim();
  if (!/^\d{1,6}(\.\d{1,8})?$/.test(t)) return null;
  const [w, f = ''] = t.split('.');
  const v = Number(BigInt(w) * 100000000n + BigInt((f + '00000000').slice(0, 8)));
  return v > 0 ? v : null;
}

const HEX32 = /^[0-9a-f]{64}$/;

/**
 * The prepare-create body for one kind, or { error }. `daa` is the node's virtual DAA
 * score from the same listing, `creator` the connected wallet's x only key.
 */
export function createBody(kind, form, { daa, creator, feeOwner, commitHex = '', feeRange = null } = {}) {
  const fee = percentToBps(form?.feePercent ?? '2');
  if (fee == null) return { error: 'The fee is a percent from 0 to 50.' };
  if (Array.isArray(feeRange) && feeRange.length === 2 && (fee < feeRange[0] || fee > feeRange[1])) {
    return { error: `The fee is ${feePercent(feeRange[0])} to ${feePercent(feeRange[1])}.` };
  }
  const key = String(creator || '').toLowerCase();
  if (!HEX32.test(key)) return { error: 'Connect a wallet address first.' };
  const now = intIn(daa, 1, Number.MAX_SAFE_INTEGER);
  if (now == null) return { error: 'The network DAA score could not be read. Try again in a moment.' };
  if (isCovexKind(kind)) {
    const pct = percentToBps(form?.feePercent ?? '2');
    const amount = kasToSompi(form?.amountKas ?? (kind === 'dead_switch' ? '25' : '10'));
    const built = covexStartState(kind, {
      creator: key,
      feeBps: pct,
      stakeSompi: amount,
      depositSompi: amount,
      moveWindowDaa: intIn(form?.moveWindowDaa ?? form?.closeInDaa ?? 36000, 600, 8640000) ?? -1,
      intervalDaa: intIn(form?.intervalDaa ?? form?.closeInDaa ?? DAY_DAA, 600, 3153600000) ?? -1,
      heir: form?.heirPk,
      commitHex,
    });
    if (built.error) return { error: built.error };
    // The generic route takes { state }; /games/{kind}/prepare-create takes gamesBody and also
    // returns the genesis value. Both refuse a state that is not the honest start.
    return { body: { state: built.state }, stakeSompi: built.valueSompi, path: `/games/${kind}/prepare-create`, gamesBody: built.gamesBody };
  }
  const nowUnix = Number.isFinite(Number(form?.nowUnix)) ? Number(form.nowUnix) : Math.floor(Date.now() / 1000);
  const closeIn = intIn(form?.closeInDaa ?? DAY_DAA, 36000, 315360000);
  if (closeIn == null) return { error: 'The close is 36000 to 315360000 DAA from now.' };
  if (kind === 'tic_match') {
    const amount = kasToSompi(form?.amountKas ?? '');
    if (amount == null || amount % 1000000 !== 0) return { error: 'The amount is KAS in steps of 0.01.' };
    if (amount < TIC_MIN_SOMPI) return { error: 'The smallest tic tac toe deposit is 1 KAS, so no coin gets locked below the contract minimum.' };
    if (amount > TIC_MAX_SOMPI) return { error: 'The largest tic tac toe deposit is 100,000 KAS.' };
    const owner = String(feeOwner || '');
    if (fee > 0 && !HEX32.test(owner)) return { error: 'The fee key is not set yet, so a match opens at 0% only.' };
    const commit = String(commitHex || '').trim().toLowerCase();
    const seatFields = HEX32.test(commit) && commit !== '00'.repeat(32) ? { commit, salt: '00'.repeat(32) } : {};
    if (seatFields.commit && (fee < 100 || fee > 200)) return { error: 'The fee is the event fee (1% to 2%).' };
    const state = {
      phase: 0, amount: amount / 1000000, fee_bps: fee, join_deadline: now + closeIn, play_deadline: now + closeIn * 2,
      turn: 1, moves: 0, winner: 0,
      c0: 0, c1: 0, c2: 0, c3: 0, c4: 0, c5: 0, c6: 0, c7: 0, c8: 0,
      x_pk: key, o_pk: '00'.repeat(32), owner_pk: HEX32.test(owner) ? owner : '00'.repeat(32),
      ...seatFields,
    };
    return { body: { state }, stakeSompi: amount };
  }
  if (kind === 'price_event') {
    const line = usdToE8(form?.lineUsd ?? '0.03');
    if (line == null) return { error: 'The line is a USD price such as 0.03.' };
    const close = now + closeIn;
    // The signed price round that decides it is the first one after the close (10 DAA a second),
    // plus 10 minutes, inside a one hour window; refunds open a day after the close.
    const resolveTs = unixAtDaa(close, now, nowUnix) + 600;
    return {
      body: { ctor: { threshold_e8: line, close_daa: close, resolve_ts: resolveTs, resolve_window: 3600, finalize_daa: close + 36000, refund_daa: close + DAY_DAA, fee_bps: fee, init_owner: key } },
      stakeSompi: EVENT_OPEN_SOMPI,
    };
  }
  if (kind === 'pool_event') {
    const lines = [form?.p1Usd ?? '0.02', form?.p2Usd ?? '0.03', form?.p3Usd ?? '0.05'].map((v) => usdToE8(v));
    if (lines.some((v) => v == null || v <= 0)) return { error: 'Each price is a USD price such as 0.03.' };
    if (!(lines[0] < lines[1] && lines[1] < lines[2])) return { error: 'The three prices must go up: lowest first.' };
    const close = now + closeIn;
    const resolveTs = unixAtDaa(close, now, nowUnix) + 600;
    return {
      body: { ctor: { t1_e8: lines[0], t2_e8: lines[1], t3_e8: lines[2], close_daa: close, resolve_ts: resolveTs, resolve_window: 3600, finalize_daa: close + 36000, refund_daa: close + DAY_DAA, fee_bps: fee, init_owner: key } },
      stakeSompi: EVENT_OPEN_SOMPI,
    };
  }
  if (kind === 'guess_pips') {
    if (fee < 100 || fee > 200) return { error: 'The fee is the event fee (1% to 2%).' };
    const stakeSompi = kasToSompi(form?.stakeKas ?? form?.amountKas ?? '1');
    if (stakeSompi == null || stakeSompi % 1000000 !== 0) return { error: 'The pool deposit is KAS in steps of 0.01.' };
    const stakeUnits = Math.round(stakeSompi / 1000000);
    if (stakeUnits < GUESS_STAKE_MIN_UNITS || stakeUnits > GUESS_STAKE_MAX_UNITS) {
      return { error: 'The pool deposit is 1 to 100,000 KAS.' };
    }
    const seedSompi = kasToSompi(form?.initPoolKas ?? '0.2');
    if (seedSompi == null || seedSompi % 1000000 !== 0) return { error: 'The starting seed pool is KAS in steps of 0.01.' };
    const initPool = Math.round(seedSompi / 1000000);
    if (initPool < 1 || initPool > GUESS_STAKE_MAX_UNITS) {
      return { error: 'The starting seed pool is 0.01 to 100,000 KAS.' };
    }
    if (initPool + stakeUnits < GUESS_PAY_POOL_MIN_UNITS) {
      return { error: 'The starting pool plus one guess must be at least 5 KAS: below that, the 2% fee coin of the payout is too small for the Kaspa network and the closest guess could not be paid.' };
    }
    const close = now + closeIn;
    const attest = close + DAY_DAA;
    const finalize = attest + 36000;
    const pay = finalize + 36000;
    const refund = attest + DAY_DAA;
    const resolveTs = unixAtDaa(attest, now, nowUnix) + 600;
    return {
      body: {
        ctor: {
          stake: stakeUnits,
          close_daa: close,
          attest_daa: attest,
          refund_daa: refund,
          finalize_daa: finalize,
          pay_daa: pay,
          resolve_ts: resolveTs,
          resolve_window: 3600,
          fee_bps: fee,
          init_owner: key,
          init_pool: initPool,
        },
      },
      stakeSompi: initPool * 1000000 + GUESS_PIPS_GAS_SOMPI,
    };
  }
  if (kind === 'guess_cent') {
    const close = now + closeIn;
    // GuessCent lists only attest_daa = close_daa + one day (864000 DAA). The round is the first
    // after attest_daa plus 10 minutes, in a one hour window. The opening coin is the pool it
    // starts with (init_pool units of 0.01 KAS); with no guess the creator takes it back after finalize_daa.
    const attest = close + DAY_DAA;
    const resolveTs = unixAtDaa(attest, now, nowUnix) + 600;
    return {
      body: { ctor: { close_daa: close, attest_daa: attest, finalize_daa: attest + 36000, resolve_ts: resolveTs, resolve_window: 3600, fee_bps: fee, init_owner: key, init_pool: EVENT_SEED_UNITS } },
      stakeSompi: EVENT_SEED_UNITS * 1000000,
    };
  }
  return { error: 'This game opens from its table.' };
}
