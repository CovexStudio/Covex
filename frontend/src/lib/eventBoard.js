// Rules for a covenant a person creates in Studio.
// One coin is one match. The same script can be published again as another coin.
// Nothing here signs, fetches, or sends KAS.

import { blake2b } from '@noble/hashes/blake2b';
import { gamesOfTable } from './gameTable.js';
import { assertSchnorrVerifies } from './redeemer/verifySchnorr.js';

export const MAINNET_BPS = 10;
export const DAY_DAA = 24 * 60 * 60 * MAINNET_BPS;
export const PRICE_LINE_E8 = 3000000;
export const LISTED_FEE_BPS = 200;
export const FEE_BPS_MAX = 5000;
export const KEEP_BPS_DEFAULT = 2500;

export const EVENT_SHAPES = Object.freeze(['price_line', 'price_guess', 'chess', 'tictactoe', 'matched']);

const SHAPE_ART = Object.freeze({
  price_line: 'needle',
  price_guess: 'digits',
  chess: 'board',
  tictactoe: 'marks',
  matched: 'pair',
});

/** Coin cover props win. A match list supplies the shape art. An unknown shape adds nothing. */
export function cardCoverOf(blocks) {
  const rows = Array.isArray(blocks) ? blocks : [];
  const cover = rows.find((row) => row && row.type === 'CoinCover');
  if (cover) return cover.props || {};
  const match = rows.find((row) => row && row.type === 'MatchList');
  const art = SHAPE_ART[match?.props?.shape] || '';
  if (!art) return null;
  return { art, layout: 'split' };
}

const HASH = /^[0-9a-f]{64}$/;

export function clampFeeBps(raw) {
  if (raw == null || raw === '' || typeof raw === 'boolean') return null;
  const s = typeof raw === 'string' ? raw.trim() : raw;
  if (s === '') return null;
  const n = typeof s === 'number' ? s : (/^\d+$/.test(s) ? Number(s) : NaN);
  if (!Number.isInteger(n) || n < 0 || n > FEE_BPS_MAX) return null;
  return n;
}

export function clampKeepBps(raw) {
  if (raw == null || raw === '' || typeof raw === 'boolean') return null;
  const s = typeof raw === 'string' ? raw.trim() : raw;
  if (s === '') return null;
  const n = typeof s === 'number' ? s : (/^\d+$/.test(s) ? Number(s) : NaN);
  if (!Number.isInteger(n) || n < 0 || n > 10000) return null;
  return n;
}

export function resolveFeeBps(raw = {}) {
  if (!raw || typeof raw !== 'object') return null;
  const direct = clampFeeBps(raw.feeBps ?? raw.fee_bps);
  if (direct != null) return direct;
  const pct = raw.fee_percent ?? raw.feePercent;
  if (pct == null || typeof pct === 'boolean') return null;
  const text = typeof pct === 'string' ? pct.trim() : pct;
  if (text === '') return null;
  const n = Number(text);
  if (!Number.isFinite(n) || n < 0 || n > 50) return null;
  return clampFeeBps(Math.round(n * 100));
}

export function formatFeePercent(bps) {
  const n = clampFeeBps(bps);
  if (n == null) return '';
  const text = (n / 100).toFixed(2).replace(/\.00$/, '').replace(/(\.\d)0$/, '$1');
  return `${text}%`;
}

export function formatUsdFromE8(e8) {
  const n = Number(e8);
  if (!Number.isSafeInteger(n) || n < 0) return '';
  const text = (n / 1e8).toFixed(8).replace(/0+$/, '').replace(/\.$/, '');
  return `$${text}`;
}

/** Leave at least 1 percent, rounded up, so a positive coin is never emptied. */
export function ownerClaimSompi(balance) {
  let n;
  try { n = BigInt(balance); } catch { return null; }
  if (n < 0n) return null;
  if (n === 0n) return { claim: 0n, leave: 0n };
  const leave = (n + 99n) / 100n;
  if (leave >= n) return { claim: 0n, leave: n };
  return { claim: n - leave, leave };
}


export const DEPOSIT_UNIT_SOMPI = 1000000n;
export const DEPOSIT_RECEIPT_SOMPI = 50000000n;
export const DEPOSIT_MIN_UNITS = 100n;
export const DEPOSIT_MAX_UNITS = 10000000n;

function asUnits(raw) {
  if (raw == null || raw === '' || typeof raw === 'boolean') return null;
  if (typeof raw === 'bigint') return raw >= 0n ? raw : null;
  if (typeof raw === 'number') return Number.isSafeInteger(raw) && raw >= 0 ? BigInt(raw) : null;
  const s = String(raw).trim();
  if (!/^\d+$/.test(s)) return null;
  try { return BigInt(s); } catch { return null; }
}

function asSompi(raw) {
  return asUnits(raw);
}

/** Quote the coin growth a deposit entry checks. A nearest cent amount above 10000000 units is left off. A price line amount is left off only when it is below 1 KAS or the next coin does not fit. A supplied fee outside 0 through 5000 is left off. A written percent that does not resolve is left off. A missing fee stays quoted. This does not build a transaction. */
export function eventDeposit(raw = {}) {
  if (!raw || typeof raw !== 'object') return null;
  const shape = raw.shape;
  if (shape !== 'price_line' && shape !== 'price_guess') return null;
  // The deposit entry requires a fee from 0 through 5000. The coin fee wins. A bps value wins. A written percent is used only when no bps value is written.
  const feeKeys = hasField(raw, ['coinFeeBps', 'coin_fee_bps'])
    ? ['coinFeeBps', 'coin_fee_bps']
    : ['feeBps', 'fee_bps'];
  if (hasField(raw, feeKeys)) {
    const fee = readI64(raw, feeKeys);
    if (fee == null || fee > BigInt(FEE_BPS_MAX)) return null;
  } else if (writtenFeePercent(raw)) {
    const fee = listedFeeBps(raw);
    if (fee == null || fee > BigInt(FEE_BPS_MAX)) return null;
  }
  // A nearest cent entry also requires the close score, the attestation, and a later final score when those scores are supplied.
  if (shape === 'price_guess' && !guessListedSchedule(raw)) return null;
  // A deposit runs while the coin is open. A missing phase stays quoted. A price line side and a nearest cent value stay quoted when they are missing.
  const phase = optionalScore(raw, ['phase']);
  if (phase === null || (phase !== undefined && phase !== 0n)) return null;
  if (shape === 'price_line') {
    const side = optionalScore(raw, ['side']);
    if (side === null || (side !== undefined && side !== 0n && side !== 1n)) return null;
  }
  if (shape === 'price_guess') {
    const cents = optionalScore(raw, ['cents', 'guessCents', 'guess_cents']);
    if (cents === null || (cents !== undefined && cents > GUESS_MAX_CENTS)) return null;
  }
  const amount = asUnits(raw.amountUnits ?? raw.amount_units);
  if (amount == null || amount < DEPOSIT_MIN_UNITS) return null;
  // A nearest cent entry stops at 10000000 units. A price line entry does not.
  if (shape === 'price_guess' && amount > DEPOSIT_MAX_UNITS) return null;
  const coin = asSompi(raw.coinSompi ?? raw.coin_sompi);
  if (coin == null) return null;
  const poolRaw = raw.poolUnits ?? raw.pool_units;
  if (poolRaw != null && poolRaw !== '') {
    const pool = asUnits(poolRaw);
    if (pool == null) return null;
    const poolSompi = pool * DEPOSIT_UNIT_SOMPI;
    if (shape === 'price_guess' && coin !== poolSompi) return null;
    if (shape === 'price_line' && coin < poolSompi) return null;
  }
  const added = fitsMul(amount, DEPOSIT_UNIT_SOMPI);
  if (added == null) return null;
  const nextCoinSompi = fitsAdd(coin, added);
  if (nextCoinSompi == null) return null;
  return {
    amountUnits: amount,
    addedSompi: added,
    receiptSompi: DEPOSIT_RECEIPT_SOMPI,
    nextCoinSompi,
  };
}

export const DEPOSIT_SENTENCE = 'A deposit of at least 1 KAS adds that amount to this coin and writes a 0.5 KAS receipt. This page does not send KAS.';
export const GUESS_POOL_SENTENCE = 'On a nearest cent coin, the coin value must already equal the recorded pool.';
export const LINE_RECEIPT_SENTENCE = 'The receipt stores the side and the amount. The next coin stays open and adds that amount on the chosen side.';
export const GUESS_RECEIPT_SENTENCE = 'The receipt stores the cents and the amount. The next coin stays open and adds that amount to the pool.';
export const RECEIPT_LIST_SENTENCE = 'Each receipt coin is 0.5 KAS. This page lists only the receipts it was given, and it does not send KAS.';

const I64_MAX = 9223372036854775807n;
export const GUESS_MAX_CENTS = 1000000000n;

function asI64(raw, min = 0n) {
  if (raw == null || raw === '' || typeof raw === 'boolean') return null;
  let n;
  if (typeof raw === 'bigint') n = raw;
  else if (typeof raw === 'number') {
    if (!Number.isSafeInteger(raw)) return null;
    n = BigInt(raw);
  } else {
    const s = String(raw).trim();
    if (!/^-?\d+$/.test(s)) return null;
    try { n = BigInt(s); } catch { return null; }
  }
  if (n < min || n > I64_MAX) return null;
  return n;
}

function readI64(raw, keys, min = 0n) {
  let found;
  for (const key of keys) {
    const value = raw[key];
    if (value == null || value === '') continue;
    const n = asI64(value, min);
    if (n == null) return null;
    if (found !== undefined && found !== n) return null;
    found = n;
  }
  return found === undefined ? null : found;
}

function readHex(raw, keys) {
  let found = null;
  for (const key of keys) {
    const value = raw[key];
    if (value == null || value === '') continue;
    if (typeof value !== 'string') return null;
    const s = value.trim().toLowerCase();
    if (!HASH.test(s)) return null;
    if (found != null && found !== s) return null;
    found = s;
  }
  return found;
}

function fitsAdd(left, right) {
  if (right < 0n || left > I64_MAX - right) return null;
  return left + right;
}

/** Fields the deposit entry writes on the next coin and on the receipt. This does not build a transaction. */
export function eventDepositRecord(raw = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const shape = raw.shape;
  if (shape !== 'price_line' && shape !== 'price_guess') return null;
  const template = readHex(raw, ['receiptTemplate', 'receipt_template']);
  const owner = readHex(raw, ['owner', 'ownerPk', 'owner_pk']);
  if (template == null || owner == null) return null;

  if (shape === 'price_line') {
    const side = readI64(raw, ['side']);
    if (side !== 0n && side !== 1n) return null;
    const totalH = readI64(raw, ['totalH', 'total_h']);
    const totalB = readI64(raw, ['totalB', 'total_b']);
    const nH = readI64(raw, ['nH', 'n_h']);
    const nB = readI64(raw, ['nB', 'n_b']);
    if (totalH == null || totalB == null || nH == null || nB == null) return null;
    const pool = fitsAdd(totalH, totalB);
    if (pool == null) return null;
    if (raw.poolUnits != null && raw.poolUnits !== '' || raw.pool_units != null && raw.pool_units !== '') {
      const given = readI64(raw, ['poolUnits', 'pool_units']);
      if (given == null || given !== pool) return null;
    }
    const money = eventDeposit({ ...raw, shape, poolUnits: pool });
    if (money == null) return null;
    const amount = money.amountUnits;
    const nextH = side === 0n ? fitsAdd(totalH, amount) : totalH;
    const nextB = side === 1n ? fitsAdd(totalB, amount) : totalB;
    const nextNH = side === 0n ? fitsAdd(nH, 1n) : nH;
    const nextNB = side === 1n ? fitsAdd(nB, 1n) : nB;
    if (nextH == null || nextB == null || nextNH == null || nextNB == null) return null;
    return {
      shape,
      amountUnits: amount,
      addedSompi: money.addedSompi,
      receiptSompi: money.receiptSompi,
      nextCoinSompi: money.nextCoinSompi,
      authOutputs: 2,
      state: {
        receiptTemplate: template,
        phase: 0n,
        totalH: nextH,
        totalB: nextB,
        nH: nextNH,
        nB: nextNB,
        claimed: 0n,
        propSide: -1n,
        propTs: 0n,
      },
      receipt: { side, amount, owner },
    };
  }

  const cents = readI64(raw, ['cents']);
  if (cents == null || cents > GUESS_MAX_CENTS) return null;
  const pool = readI64(raw, ['pool', 'poolUnits', 'pool_units']);
  const settled = readI64(raw, ['settled'], -1n);
  const bestCents = readI64(raw, ['bestCents', 'best_cents']);
  const bestDistance = readI64(raw, ['bestDistance', 'best_distance']);
  const bestSet = readI64(raw, ['bestSet', 'best_set']);
  const bestOwner = readHex(raw, ['bestOwner', 'best_owner']);
  if (pool == null || settled == null || bestCents == null || bestDistance == null || bestSet == null || bestOwner == null) return null;
  if (settled > GUESS_MAX_CENTS || bestCents > GUESS_MAX_CENTS || bestDistance > GUESS_MAX_CENTS) return null;
  if (bestSet !== 0n && bestSet !== 1n) return null;
  const money = eventDeposit({ ...raw, shape, poolUnits: pool });
  if (money == null) return null;
  const nextPool = fitsAdd(pool, money.amountUnits);
  if (nextPool == null) return null;
  return {
    shape,
    amountUnits: money.amountUnits,
    addedSompi: money.addedSompi,
    receiptSompi: money.receiptSompi,
    nextCoinSompi: money.nextCoinSompi,
    authOutputs: 2,
    state: {
      receiptTemplate: template,
      phase: 0n,
      pool: nextPool,
      settled,
      bestCents,
      bestDistance,
      bestSet,
      bestOwner,
    },
    receipt: { cents, amount: money.amountUnits, owner },
  };
}


function refusedPlan(reason, extra = {}) {
  return { accepted: false, reason, ...extra };
}

/** Two covenant outputs a deposit would write. This does not submit a transaction. */
export function eventDepositPlan(raw = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  if (!hasField(raw, ['walletSompi', 'wallet_sompi'])) return null;
  const wallet = readI64(raw, ['walletSompi', 'wallet_sompi']);
  const record = eventDepositRecord(raw);
  if (wallet == null || record == null) return null;
  const needed = fitsAdd(record.addedSompi, record.receiptSompi);
  if (needed == null) return null;
  if (wallet < needed) return refusedPlan('short', { neededSompi: needed, walletSompi: wallet });
  const change = wallet - needed;
  const outputs = [
    { index: 0, role: 'state', valueSompi: record.nextCoinSompi, authorizingInput: 0, covenant: true },
    { index: 1, role: 'receipt', valueSompi: record.receiptSompi, authorizingInput: 0, covenant: true },
  ];
  if (change > 0n) {
    outputs.push({ index: 2, role: 'remainder', valueSompi: change, covenant: false });
  }
  return {
    accepted: true,
    shape: record.shape,
    oneOutput: false,
    authOutputs: 2,
    covenantInputs: 1,
    covenantIndex: 0,
    walletSompi: wallet,
    neededSompi: needed,
    changeSompi: change,
    outputs,
  };
}

export function eventDepositPlanSentence(plan) {
  if (!plan) return '';
  if (!plan.accepted) {
    if (plan.reason === 'short') {
      const needed = formatSompiKas(plan.neededSompi);
      if (!needed) return '';
      return `The wallet coins are short of the ${needed} this deposit needs. This page does not send KAS.`;
    }
    return 'This deposit plan is refused. This page does not send KAS.';
  }
  const wallet = formatSompiKas(plan.walletSompi);
  const next = formatSompiKas(plan.outputs[0].valueSompi);
  const receipt = formatSompiKas(plan.outputs[1].valueSompi);
  const remainder = plan.changeSompi === 0n ? '' : formatSompiKas(plan.changeSompi);
  if (!wallet || !next || !receipt || (plan.changeSompi !== 0n && !remainder)) return '';
  const tail = plan.changeSompi === 0n ? 'There is no remainder.' : `The remainder is ${remainder}.`;
  return `Wallet coins of ${wallet} fund this deposit. Output 0 is the next coin of ${next}. Output 1 is the ${receipt} receipt. ${tail} This page does not send KAS.`;
}


const SMALLEST_OUTPUT_SOMPI = 10000n;
const OUTPOINT_INDEX_MAX = 4294967295n;

function readOutpoint(row) {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return null;
  const txid = readHex(row, ['txid', 'transactionId', 'transaction_id']);
  const index = readI64(row, ['index', 'outpointIndex', 'outpoint_index']);
  const value = readI64(row, ['valueSompi', 'value_sompi', 'coinSompi', 'coin_sompi']);
  if (txid == null || index == null || value == null || index > OUTPOINT_INDEX_MAX) return null;
  return { txid, index, valueSompi: value };
}

function firstPresent(raw, keys) {
  for (const key of keys) {
    if (raw[key] != null && raw[key] !== '') return raw[key];
  }
  return undefined;
}

function refusedInputs(reason, extra = {}) {
  return { accepted: false, reason, ...extra };
}

/** Names the coins a deposit would spend. Input 0 is the one input of this covenant. Wallet coins are plain inputs beside it. Version 1 because the outputs are bound. This does not submit. */
export function eventDepositInputs(raw = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const stateRaw = firstPresent(raw, ['stateOutpoint', 'state_outpoint']);
  const walletRaw = firstPresent(raw, ['walletOutpoints', 'wallet_outpoints']);
  if (stateRaw === undefined && walletRaw === undefined) return null;
  // A state coin named for another entry is not a deposit.
  if (walletRaw === undefined && !hasField(raw, ['walletSompi', 'wallet_sompi'])) return null;
  if (hasField(raw, ['signature', 'sig', 'witness'])) return refusedInputs('signed');
  if (stateRaw === undefined) return refusedInputs('state');
  if (walletRaw === undefined) return refusedInputs('wallet');
  if (!Array.isArray(walletRaw)) return null;
  const state = readOutpoint(stateRaw);
  if (state == null) return null;
  const wallet = [];
  for (const row of walletRaw) {
    const coin = readOutpoint(row);
    if (coin == null) return null;
    if (coin.valueSompi <= 0n) return refusedInputs('value');
    wallet.push(coin);
  }
  if (wallet.length === 0) return refusedInputs('wallet');
  const seen = new Set([`${state.txid}:${state.index}`]);
  for (const coin of wallet) {
    const key = `${coin.txid}:${coin.index}`;
    if (seen.has(key)) return refusedInputs('duplicate');
    seen.add(key);
  }
  let sum = 0n;
  for (const coin of wallet) {
    sum = fitsAdd(sum, coin.valueSompi);
    if (sum == null) return null;
  }
  if (hasField(raw, ['walletSompi', 'wallet_sompi'])) {
    const given = readI64(raw, ['walletSompi', 'wallet_sompi']);
    if (given == null || given !== sum) return refusedInputs('sum');
  }
  const coinSompi = readI64(raw, ['coinSompi', 'coin_sompi']);
  if (coinSompi == null || state.valueSompi !== coinSompi) return refusedInputs('coin');
  const planned = eventDepositPlan({ ...raw, walletSompi: sum });
  if (planned == null) return null;
  if (!planned.accepted) return planned;
  if (planned.changeSompi > 0n && planned.changeSompi < SMALLEST_OUTPUT_SOMPI) {
    return refusedInputs('dust', { changeSompi: planned.changeSompi });
  }
  const inputs = [
    {
      index: 0,
      role: 'state',
      txid: state.txid,
      outpointIndex: state.index,
      valueSompi: state.valueSompi,
      covenant: true,
    },
    ...wallet.map((coin, index) => ({
      index: index + 1,
      role: 'wallet',
      txid: coin.txid,
      outpointIndex: coin.index,
      valueSompi: coin.valueSompi,
      covenant: false,
    })),
  ];
  return {
    accepted: true,
    shape: planned.shape,
    version: 1,
    submit: false,
    covenantBound: true,
    oneOutput: false,
    walletInputs: BigInt(wallet.length),
    inputs,
    outputs: planned.outputs,
    changeSompi: planned.changeSompi,
  };
}

export function eventDepositInputsSentence(plan) {
  if (!plan) return '';
  if (!plan.accepted) {
    if (plan.reason === 'short') return eventDepositPlanSentence(plan);
    if (plan.reason === 'dust') return 'The remainder is below the smallest output. This page does not send KAS.';
    if (plan.reason === 'duplicate') return 'The same coin is used twice. This page does not send KAS.';
    if (plan.reason === 'signed') return 'This plan refuses a signature. This page does not send KAS.';
    if (plan.reason === 'coin') return 'The state coin value does not match this coin. This page does not send KAS.';
    if (plan.reason === 'sum') return 'The wallet total does not match the wallet coins. This page does not send KAS.';
    if (plan.reason === 'wallet') return 'A deposit needs wallet coins. This page does not send KAS.';
    if (plan.reason === 'state') return 'The state coin is not on this page. This page does not send KAS.';
    if (plan.reason === 'value') return 'A wallet coin needs a value. This page does not send KAS.';
    return 'This deposit plan is refused. This page does not send KAS.';
  }
  const next = formatSompiKas(plan.outputs[0].valueSompi);
  const receipt = formatSompiKas(plan.outputs[1].valueSompi);
  if (!next || !receipt) return '';
  const count = plan.walletInputs === 1n ? '1 wallet coin follows' : `${plan.walletInputs} wallet coins follow`;
  const tail = plan.changeSompi === 0n ? 'There is no remainder.' : `The remainder is ${formatSompiKas(plan.changeSompi)}.`;
  if (plan.changeSompi !== 0n && !formatSompiKas(plan.changeSompi)) return '';
  return `Input 0 is the state coin. It is the one input of this covenant. ${count}. Output 0 is the next coin of ${next}. Output 1 is the ${receipt} receipt. ${tail} This page does not send KAS.`;
}

function hasField(raw, keys) {
  return keys.some((key) => raw[key] != null && raw[key] !== '');
}

/** A coin id on a supplied row. An empty field stays unset. A value that is not 64 hex is refused. This does not fetch. */
function covenantIdOf(row) {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return undefined;
  const keys = ['covenantId', 'covenant_id'];
  let found;
  for (const key of keys) {
    const value = row[key];
    if (value == null || value === '') continue;
    if (typeof value !== 'string') return null;
    const s = value.trim().toLowerCase();
    if (!HASH.test(s)) return null;
    if (found !== undefined && found !== s) return null;
    found = s;
  }
  return found;
}

function pageCovenantId(live, raw) {
  const fromLive = live && typeof live === 'object' && !Array.isArray(live) ? covenantIdOf(live) : undefined;
  if (typeof fromLive === 'string' || fromLive === null) return fromLive;
  return covenantIdOf(raw);
}

function stateForPage(live, pageId) {
  const state = live?.state && typeof live.state === 'object' && !Array.isArray(live.state) ? live.state : null;
  if (typeof pageId !== 'string') return state || {};
  if (!state) return {};
  const id = covenantIdOf(state);
  if (id === undefined || id === pageId) return state;
  return {};
}

function withoutCoinId(state) {
  if (!state || typeof state !== 'object' || Array.isArray(state)) return {};
  const copy = { ...state };
  delete copy.covenantId;
  delete copy.covenant_id;
  return copy;
}

/** A supplied row for this coin. Another coin is left off. A row with no id stays. This does not fetch. */
function suppliedForPage(row, pageId) {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return null;
  if (typeof pageId !== 'string') return row;
  const id = covenantIdOf(row);
  if (id === undefined || id === pageId) return row;
  return null;
}



function oneReceipt(shape, row) {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return null;
  const owner = readHex(row, ['owner', 'ownerPk', 'owner_pk']);
  const amount = readI64(row, ['amount', 'amountUnits', 'amount_units']);
  const value = readI64(row, ['coinSompi', 'coin_sompi', 'valueSompi', 'value_sompi']);
  if (owner == null || amount == null || value == null) return null;
  if (amount < DEPOSIT_MIN_UNITS || value !== DEPOSIT_RECEIPT_SOMPI) return null;
  if (shape === 'price_guess' && amount > DEPOSIT_MAX_UNITS) return null;
  if (shape === 'price_line') {
    const side = readI64(row, ['side']);
    if (side !== 0n && side !== 1n) return null;
    return { side, amount, owner };
  }
  const cents = readI64(row, ['cents']);
  if (cents == null || cents > GUESS_MAX_CENTS) return null;
  return { cents, amount, owner };
}

/** Receipt coins a reader already supplied. Another coin is left off when this read names one coin. This does not fetch coins and does not send KAS. */
export function eventReceiptList(raw = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const shape = raw.shape;
  if (shape !== 'price_line' && shape !== 'price_guess') return null;
  if (!Array.isArray(raw.receipts)) return null;
  const ownerKeys = ['owner', 'ownerPk', 'owner_pk'];
  let only = null;
  if (hasField(raw, ownerKeys)) {
    only = readHex(raw, ownerKeys);
    if (only == null) return null;
  }
  const receipts = [];
  let dropped = 0;
  let listedUnits = 0n;
  let higherUnits = 0n;
  let lowerUnits = 0n;
  let higherCount = 0;
  let lowerCount = 0;
  const pageId = covenantIdOf(raw);
  for (const row of raw.receipts) {
    if (typeof pageId === 'string') {
      const id = covenantIdOf(row);
      if (id === null || (typeof id === 'string' && id !== pageId)) {
        dropped += 1;
        continue;
      }
    }
    const item = oneReceipt(shape, row);
    if (item == null) {
      dropped += 1;
      continue;
    }
    if (only != null && item.owner !== only) continue;
    receipts.push(item);
    listedUnits += item.amount;
    if (shape === 'price_line' && item.side === 0n) {
      higherUnits += item.amount;
      higherCount += 1;
    }
    if (shape === 'price_line' && item.side === 1n) {
      lowerUnits += item.amount;
      lowerCount += 1;
    }
  }
  const out = { shape, receipts, listedUnits, kept: receipts.length, dropped };
  if (shape === 'price_line') {
    out.higherUnits = higherUnits;
    out.lowerUnits = lowerUnits;
    out.higherCount = higherCount;
    out.lowerCount = lowerCount;
  }
  return out;
}

export function guessCloseDaa(attestDaa) {
  let n;
  try { n = BigInt(attestDaa); } catch { return null; }
  if (n < 0n) return null;
  if (n < BigInt(DAY_DAA)) return null;
  return n - BigInt(DAY_DAA);
}

export function wholeDaa(raw) {
  if (raw == null || raw === '' || typeof raw === 'boolean') return null;
  const s = typeof raw === 'string' ? raw.trim() : raw;
  if (typeof s === 'number') return Number.isSafeInteger(s) && s >= 0 ? s : null;
  if (!/^\d+$/.test(s)) return null;
  const n = Number(s);
  return Number.isSafeInteger(n) ? n : null;
}

export function eventSettings(raw = {}) {
  const shape = EVENT_SHAPES.includes(raw.shape) ? raw.shape : '';
  const feeBps = resolveFeeBps(raw);
  let keepBps = clampKeepBps(raw.keepBps ?? raw.keep_bps);
  if (keepBps == null && shape === 'price_line') keepBps = KEEP_BPS_DEFAULT;
  let thresholdE8 = wholeDaa(raw.thresholdE8 ?? raw.threshold_e8);
  if (thresholdE8 == null && shape === 'price_line') thresholdE8 = PRICE_LINE_E8;
  const attestDaa = wholeDaa(raw.attestDaa ?? raw.attest_daa);
  return {
    shape,
    feeBps,
    keepBps,
    thresholdE8,
    attestDaa,
    art: SHAPE_ART[shape] || '',
  };
}

function markAsked(value) {
  return value === true || value === 1 || value === '1' || (Boolean(value) && typeof value === 'object' && !Array.isArray(value));
}

function blankPageValue(value) {
  return value == null || (typeof value === 'string' && value.trim() === '');
}

function writtenPageFields(raw) {
  const written = {};
  if (!raw || typeof raw !== 'object') return written;
  for (const [key, value] of Object.entries(raw)) {
    if (!blankPageValue(value)) written[key] = value;
  }
  return written;
}

function pageKeysBlank(raw, keys) {
  if (!raw || typeof raw !== 'object') return false;
  const present = keys.filter((key) => Object.prototype.hasOwnProperty.call(raw, key));
  return present.length > 0 && present.every((key) => blankPageValue(raw[key]));
}

function applyWrittenPair(view, raw, keys) {
  if (!raw || typeof raw !== 'object') return;
  let chosen;
  for (const key of keys) {
    if (Object.prototype.hasOwnProperty.call(raw, key) && !blankPageValue(raw[key])) {
      chosen = key;
      break;
    }
  }
  if (!chosen) return;
  for (const key of keys) {
    if (key !== chosen) delete view[key];
  }
  view[chosen] = raw[chosen];
}

/** The coin view the match list and the site terminal share. A named coin keeps the state, the receipts, the state coin, and the receipt coin for that coin. A written page value wins. A blank page value, including a field that is only spaces, leaves the supplied coin value in place. This does not fetch coins or send KAS. */
export function eventPageView(raw = {}, live = null) {
  const settings = eventSettings(raw);
  const shape = settings.shape || raw.shape;
  const priced = shape === 'price_line' || shape === 'price_guess';
  const pageId = priced ? pageCovenantId(live, raw) : undefined;
  const validId = typeof pageId === 'string' ? pageId : undefined;
  const suppliedState = priced
    ? withoutCoinId(stateForPage(live, validId))
    : (live?.state && typeof live.state === 'object' && !Array.isArray(live.state) ? live.state : {});
  const coinFee = suppliedState.feeBps ?? suppliedState.fee_bps;
  const view = { ...suppliedState, ...writtenPageFields(raw), shape };
  if (validId) {
    delete view.covenant_id;
    view.covenantId = validId;
  }
  // A blank page fee stays blank. Quotes still read the coin fee.
  applyWrittenPair(view, raw, ['feeBps', 'fee_bps']);
  if (pageKeysBlank(raw, ['feeBps', 'fee_bps'])) {
    delete view.feeBps;
    delete view.fee_bps;
  }
  applyWrittenPair(view, raw, ['fee_percent', 'feePercent']);
  if (pageKeysBlank(raw, ['fee_percent', 'feePercent'])) {
    delete view.fee_percent;
    delete view.feePercent;
  }
  applyWrittenPair(view, raw, ['keepBps', 'keep_bps']);
  applyWrittenPair(view, raw, ['thresholdE8', 'threshold_e8']);
  applyWrittenPair(view, raw, ['attestDaa', 'attest_daa']);
  if (coinFee != null && coinFee !== '') view.coinFeeBps = coinFee;
  if (Array.isArray(live?.receipts)) view.receipts = live.receipts;
  const pageFilter = priced ? validId : undefined;
  const receipt = suppliedForPage(live?.receipt, pageFilter);
  if (receipt) {
    if (receipt.side != null && receipt.side !== '') view.receiptSide = receipt.side;
    const receiptAmount = receipt.amountUnits ?? receipt.amount_units ?? receipt.amount;
    if (receiptAmount != null && receiptAmount !== '') view.receiptAmount = receiptAmount;
    const guessCents = receipt.guessCents ?? receipt.guess_cents ?? receipt.cents;
    if (guessCents != null && guessCents !== '') view.guessCents = guessCents;
    const receiptValue = receipt.coinSompi ?? receipt.coin_sompi ?? receipt.valueSompi ?? receipt.value_sompi;
    if (receiptValue != null && receiptValue !== '') view.receiptSompi = receiptValue;
  }
  const priceE8 = suppliedState.priceE8 ?? suppliedState.price_e8;
  if (priceE8 != null && priceE8 !== '') view.priceE8 = priceE8;
  const moveCell = live?.moveCell ?? live?.move_cell ?? (live?.move && typeof live.move === 'object' ? live.move.cell : undefined);
  if (moveCell != null && moveCell !== '') view.cell = moveCell;
  const joinSource = live?.join && typeof live.join === 'object' && !Array.isArray(live.join) ? live.join : null;
  const joiner = live?.joiner ?? live?.joinerPk ?? live?.joiner_pk ?? joinSource?.joiner ?? joinSource?.joinerPk ?? joinSource?.pk;
  if (joiner != null && joiner !== '') view.joiner = joiner;
  const refundSource = live?.refund && typeof live.refund === 'object' && !Array.isArray(live.refund) ? live.refund : null;
  const blockScore = live?.daa ?? live?.blockScore ?? live?.block_score ?? refundSource?.daa ?? refundSource?.blockScore ?? refundSource?.block_score;
  if (blockScore != null && blockScore !== '') view.daa = blockScore;
  if (markAsked(live?.resign)) view.resign = true;
  if (markAsked(live?.cancel)) view.cancel = true;
  if (markAsked(live?.release)) view.release = true;
  if (view.receiptSompi == null || view.receiptSompi === '') {
    const receiptSompi = live?.receiptSompi ?? live?.receipt_sompi;
    if (receiptSompi != null && receiptSompi !== '') view.receiptSompi = receiptSompi;
  }
  const timeoutSource = live?.timeout && typeof live.timeout === 'object' && !Array.isArray(live.timeout) ? live.timeout : null;
  const playDaa = live?.playDaa ?? live?.play_daa ?? timeoutSource?.daa ?? timeoutSource?.playDaa ?? timeoutSource?.play_daa;
  if (playDaa != null && playDaa !== '') view.playDaa = playDaa;
  const depositSource = suppliedForPage(live?.deposit, pageFilter);
  const walletSompi = live?.walletSompi ?? live?.wallet_sompi ?? depositSource?.walletSompi ?? depositSource?.wallet_sompi;
  if (walletSompi != null && walletSompi !== '') view.walletSompi = walletSompi;
  const stateOutpoint = suppliedForPage(live?.stateOutpoint ?? live?.state_outpoint, pageFilter);
  if (stateOutpoint) view.stateOutpoint = stateOutpoint;
  const joinerOutpoint = live?.joinerOutpoint ?? live?.joiner_outpoint;
  if (joinerOutpoint && typeof joinerOutpoint === 'object' && !Array.isArray(joinerOutpoint)) {
    view.joinerOutpoint = joinerOutpoint;
  }
  const receiptOutpoint = suppliedForPage(live?.receiptOutpoint ?? live?.receipt_outpoint, pageFilter);
  if (receiptOutpoint) view.receiptOutpoint = receiptOutpoint;
  // Wallet coins are plain inputs. A coin id on them does not select this covenant.
  const walletOutpoints = live?.walletOutpoints ?? live?.wallet_outpoints;
  if (Array.isArray(walletOutpoints)) view.walletOutpoints = walletOutpoints;
  if (priced && validId) {
    const origin = live && typeof live === 'object' && !Array.isArray(live) ? live : {};
    const coinRead = eventCovenantReadSentence({
      shape,
      covenantId: validId,
      state: origin.state,
      receipts: origin.receipts,
      receipt: origin.receipt,
      stateOutpoint: origin.stateOutpoint ?? origin.state_outpoint,
      receiptOutpoint: origin.receiptOutpoint ?? origin.receipt_outpoint,
      deposit: origin.deposit,
    });
    if (coinRead) view.coinRead = coinRead;
  }
  return view;
}

export function feeSentence(bps) {
  const label = formatFeePercent(bps);
  if (!label) return '';
  return `${label} is written on this page. It stays in this covenant. Kaspa only enforces a fee the redeem actually checks.`;
}

export const OWNER_CLAIM_SENTENCE = 'Every game pays the event fee into the event’s one fee vault. Only the event creator may withdraw it: up to 99.9% while the event is open, or 100% after the creator closes the event on Kaspa (a closed event takes no new games and never reopens).';

export const MATCH_SENTENCE = 'This coin is one match. Another coin of the same script is another match. A second person joins by matching the amount.';


const LINE_PHASES = Object.freeze(['open', 'closed', 'proposed', 'final', 'refund']);
const GUESS_PHASES = Object.freeze(['open', 'sealed', 'attested', 'paid']);

function phaseOf(raw, names) {
  const phase = readI64(raw, ['phase']);
  if (phase == null || phase >= BigInt(names.length)) return null;
  return { phase, label: names[Number(phase)] };
}

export function formatUnitsKas(units) {
  if (typeof units !== 'bigint' || units < 0n) return '';
  const whole = units / 100n;
  const frac = (units % 100n).toString().padStart(2, '0').replace(/0+$/, '');
  return frac ? `${whole}.${frac} KAS` : `${whole} KAS`;
}

function unitsToSompi(units) {
  if (units > I64_MAX / DEPOSIT_UNIT_SOMPI) return null;
  return units * DEPOSIT_UNIT_SOMPI;
}

function entryCount(n) {
  return n === 1n ? '1 entry' : `${n} entries`;
}

/** Phase and totals of a coin the page was given. This does not fetch the coin. */
export function eventStateRead(raw = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const coin = readI64(raw, ['coinSompi', 'coin_sompi']);
  if (coin == null) return null;
  if (raw.shape === 'price_line') {
    const named = phaseOf(raw, LINE_PHASES);
    if (named == null) return null;
    const totalH = readI64(raw, ['totalH', 'total_h']);
    const totalB = readI64(raw, ['totalB', 'total_b']);
    const nH = readI64(raw, ['nH', 'n_h']);
    const nB = readI64(raw, ['nB', 'n_b']);
    if (totalH == null || totalB == null || nH == null || nB == null) return null;
    const pool = fitsAdd(totalH, totalB);
    const poolSompi = pool == null ? null : unitsToSompi(pool);
    if (pool == null || poolSompi == null) return null;
    const covers = coin >= poolSompi;
    return {
      shape: 'price_line',
      phase: named.phase,
      phaseLabel: named.label,
      totalH,
      totalB,
      nH,
      nB,
      poolUnits: pool,
      coinSompi: coin,
      depositOpen: named.phase === 0n && covers,
      coinCoversPool: covers,
    };
  }
  if (raw.shape === 'price_guess') {
    const named = phaseOf(raw, GUESS_PHASES);
    if (named == null) return null;
    const pool = readI64(raw, ['pool', 'poolUnits', 'pool_units']);
    if (pool == null) return null;
    const poolSompi = unitsToSompi(pool);
    if (poolSompi == null) return null;
    let best = null;
    const bestKeys = ['bestCents', 'best_cents', 'bestDistance', 'best_distance', 'bestSet', 'best_set', 'bestOwner', 'best_owner'];
    if (hasField(raw, bestKeys)) {
      const bestCents = readI64(raw, ['bestCents', 'best_cents']);
      const bestDistance = readI64(raw, ['bestDistance', 'best_distance']);
      const bestSet = readI64(raw, ['bestSet', 'best_set']);
      const bestOwner = readHex(raw, ['bestOwner', 'best_owner']);
      if (bestCents == null || bestDistance == null || bestSet == null || bestOwner == null) return null;
      if (bestCents > GUESS_MAX_CENTS || bestDistance > GUESS_MAX_CENTS) return null;
      if (bestSet !== 0n && bestSet !== 1n) return null;
      best = { bestCents, bestDistance, bestSet, bestOwner };
    }
    let settled;
    if (hasField(raw, ['settled'])) {
      settled = readI64(raw, ['settled'], -1n);
      if (settled == null || settled > GUESS_MAX_CENTS) return null;
    }
    const matches = coin === poolSompi;
    return {
      shape: 'price_guess',
      phase: named.phase,
      phaseLabel: named.label,
      poolUnits: pool,
      coinSompi: coin,
      depositOpen: named.phase === 0n && matches,
      coinMatchesPool: matches,
      ...(best || {}),
      ...(settled === undefined ? {} : { settled }),
    };
  }
  return null;
}

export function eventStatusSentence(state) {
  if (!state || (state.shape !== 'price_line' && state.shape !== 'price_guess')) return '';
  if (state.shape === 'price_line') {
    const higher = formatUnitsKas(state.totalH);
    const lower = formatUnitsKas(state.totalB);
    if (!higher || !lower || typeof state.nH !== 'bigint' || typeof state.nB !== 'bigint') return '';
    let tail = 'Another deposit cannot be added.';
    if (state.depositOpen) tail = 'Another deposit can be added.';
    else if (state.phase === 0n && state.coinCoversPool === false) tail = 'The coin value is below the recorded totals.';
    return `This coin is ${state.phaseLabel}. Higher holds ${higher} from ${entryCount(state.nH)} and lower holds ${lower} from ${entryCount(state.nB)}. ${tail}`;
  }
  const pool = formatUnitsKas(state.poolUnits);
  if (!pool) return '';
  const parts = [`This coin is ${state.phaseLabel}.`, `The pool holds ${pool}.`];
  if (state.bestSet === 1n) parts.push(`The recorded guess is ${state.bestCents} cents.`);
  else if (state.bestSet === 0n) parts.push('No guess is recorded yet.');
  if (typeof state.settled === 'bigint' && state.settled >= 0n && state.phase >= 2n) {
    parts.push(`The attested price is ${state.settled} cents.`);
  }
  if (state.depositOpen) parts.push('Another deposit can be added.');
  else if (state.phase === 0n && state.coinMatchesPool === false) parts.push('The coin value must equal the pool.');
  else parts.push('Another deposit cannot be added.');
  return parts.join(' ');
}

export function eventReceiptSentence(raw = {}) {
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.receipts)) return '';
  const list = eventReceiptList(raw);
  if (!list) return '';
  if (list.kept === 0 && list.dropped === 0) return 'No receipts were given.';
  const parts = [];
  if (list.kept === 0) parts.push('No receipt coins were kept.');
  else if (list.kept === 1) parts.push(`Listed receipts hold ${formatUnitsKas(list.listedUnits)} on 1 coin.`);
  else parts.push(`Listed receipts hold ${formatUnitsKas(list.listedUnits)} on ${list.kept} coins.`);
  if (list.dropped === 1) parts.push('1 coin was left off.');
  else if (list.dropped > 1) parts.push(`${list.dropped} coins were left off.`);
  return parts.join(' ');
}

/** One coin the page was asked to read. A missing list adds nothing. A supplied state coin, receipt coin, or deposit for another coin is left off the quote. This does not fetch and does not send KAS. */
export function eventCovenantReadSentence(raw = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return '';
  const shape = raw.shape;
  if (shape !== 'price_line' && shape !== 'price_guess') return '';
  const pageId = covenantIdOf(raw);
  if (typeof pageId !== 'string') return '';
  const state = raw.state;
  const given = state && typeof state === 'object' && !Array.isArray(state);
  let stateLine = 'No state was given.';
  if (given) {
    const id = covenantIdOf(state);
    stateLine = (id === null || (typeof id === 'string' && id !== pageId))
      ? 'The supplied state is a different coin.'
      : 'The state is for this coin.';
  }
  const listLine = Array.isArray(raw.receipts)
    ? eventReceiptSentence({ shape, receipts: raw.receipts, covenantId: pageId })
    : 'No receipt list was given.';
  const givenReceipt = raw.receipt && typeof raw.receipt === 'object' && !Array.isArray(raw.receipt);
  let receiptLine = '';
  if (givenReceipt) {
    const id = covenantIdOf(raw.receipt);
    receiptLine = (id === null || (typeof id === 'string' && id !== pageId))
      ? 'The supplied receipt is a different coin.'
      : 'The receipt is for this coin.';
  }
  const coinLine = (row, kept, other) => {
    if (!row || typeof row !== 'object' || Array.isArray(row)) return '';
    const id = covenantIdOf(row);
    if (id === null || (typeof id === 'string' && id !== pageId)) return other;
    return kept;
  };
  const stateCoinLine = coinLine(
    raw.stateOutpoint,
    'The state coin is for this coin.',
    'The supplied state coin is a different coin.',
  );
  const receiptCoinLine = coinLine(
    raw.receiptOutpoint,
    'The receipt coin is for this coin.',
    'The supplied receipt coin is a different coin.',
  );
  const depositLine = coinLine(
    raw.deposit,
    'The deposit is for this coin.',
    'The supplied deposit is a different coin.',
  );
  const middle = [stateLine, receiptLine, stateCoinLine, receiptCoinLine, depositLine, listLine].filter(Boolean).join(' ');
  return `This read is for one coin. ${middle} This page does not send KAS.`;
}


const MATCH_PHASES = Object.freeze(['waiting', 'live', 'finished', 'fee']);

function feePercentFromBps(bps) {
  if (typeof bps !== 'bigint' || bps < 0n) return '';
  const whole = bps / 100n;
  const frac = (bps % 100n).toString().padStart(2, '0').replace(/0+$/, '');
  return frac ? `${whole}.${frac}%` : `${whole}%`;
}

function readCells(raw) {
  const fromList = Array.isArray(raw.cells) ? raw.cells : null;
  if (fromList && fromList.length !== 9) return null;
  const cells = [];
  for (let i = 0; i < 9; i += 1) {
    const named = raw[`c${i}`];
    const namedSet = named != null && named !== '';
    if (!namedSet && fromList == null) return null;
    const a = namedSet ? asI64(named) : null;
    const b = fromList == null ? null : asI64(fromList[i]);
    if (namedSet && a == null) return null;
    if (fromList != null && b == null) return null;
    if (namedSet && fromList != null && a !== b) return null;
    const n = namedSet ? a : b;
    if (n < 0n || n > 2n) return null;
    cells.push(n);
  }
  return cells;
}

function boardText(cells) {
  return cells.map((n) => (n === 1n ? 'X' : n === 2n ? 'O' : '.')).join('');
}

function seatName(turn) {
  if (turn === 1n) return 'X';
  if (turn === 2n) return 'O';
  return '';
}

/** One tic tac toe coin the page was given. This does not fetch the coin. */
export function eventMatchRead(raw = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || raw.shape !== 'tictactoe') return null;
  const named = phaseOf(raw, MATCH_PHASES);
  if (named == null) return null;
  const amount = readI64(raw, ['amount', 'amountUnits', 'amount_units']);
  const feeBps = listedFeeBps(raw);
  const joinDeadline = readI64(raw, ['joinDeadline', 'join_deadline']);
  const playDeadline = readI64(raw, ['playDeadline', 'play_deadline']);
  const turn = readI64(raw, ['turn']);
  const moves = readI64(raw, ['moves']);
  const winner = readI64(raw, ['winner']);
  const coin = readI64(raw, ['coinSompi', 'coin_sompi']);
  if ([amount, feeBps, joinDeadline, playDeadline, turn, moves, winner, coin].includes(null)) return null;
  if (turn > 2n || moves > 9n || winner > 3n) return null;
  const poolUnits = fitsAdd(amount, amount);
  const one = amount == null ? null : unitsToSompi(amount);
  const poolSompi = poolUnits == null ? null : unitsToSompi(poolUnits);
  if (poolUnits == null || one == null || poolSompi == null) return null;
  if (poolUnits > 0n && feeBps > I64_MAX / poolUnits) return null;
  const cells = readCells(raw);
  if (cells == null) return null;
  const keyNames = [['xPk', 'x_pk'], ['oPk', 'o_pk'], ['ownerPk', 'owner_pk']];
  const keys = {};
  for (const pair of keyNames) {
    if (!hasField(raw, pair)) continue;
    const hex = readHex(raw, pair);
    if (hex == null) return null;
    keys[pair[0]] = hex;
  }
  const listed = amount >= DEPOSIT_MIN_UNITS
    && amount <= DEPOSIT_MAX_UNITS
    && feeBps <= 5000n
    && playDeadline > joinDeadline;
  const coinMatches = named.phase === 0n ? coin === one : coin === poolSompi;
  return {
    shape: 'tictactoe',
    phase: named.phase,
    phaseLabel: named.label,
    amountUnits: amount,
    feeBps,
    feeUnits: (poolUnits * feeBps) / 10000n,
    joinDeadline,
    playDeadline,
    turn,
    moves,
    winner,
    cells,
    board: boardText(cells),
    listed,
    joinOpen: listed && named.phase === 0n && turn === 1n && moves === 0n && winner === 0n && coin === one,
    coinSompi: coin,
    coinMatches,
    ...keys,
  };
}

export function eventMatchSentence(state) {
  if (!state || state.shape !== 'tictactoe') return '';
  const amount = formatUnitsKas(state.amountUnits);
  const fee = feePercentFromBps(state.feeBps);
  if (!amount || fee === '') return '';
  const parts = [];
  parts.push(state.phase === 3n ? 'This coin holds the fee.' : `This coin is ${state.phaseLabel}.`);
  parts.push(`The amount is ${amount}.`);
  parts.push(`This coin records a creator fee of ${fee}.`);
  if (state.phase === 0n) {
    if (!state.listed) parts.push('It is not listed, so a second person cannot join.');
    else if (state.joinOpen) parts.push('A second person joins by matching that amount.');
    else if (!state.coinMatches) parts.push('The coin value must equal that amount before a second person joins.');
    else parts.push('A second person cannot join.');
    parts.push(`A refund can use block score ${state.joinDeadline}. A join can still match the amount until that refund.`);
  } else if (state.phase === 1n) {
    const seat = seatName(state.turn);
    if (seat && state.moves < 9n) parts.push(`${seat} is to move.`);
    parts.push(`The board is ${state.board}.`);
    const marks = state.cells.filter((cell) => cell !== 0n).length;
    if (BigInt(marks) !== state.moves) parts.push(`The coin records ${state.moves} moves.`);
    if (!state.coinMatches) parts.push('The coin value must equal twice the amount.');
  } else if (state.phase === 2n) {
    if (state.winner === 1n) parts.push('X won.');
    else if (state.winner === 2n) parts.push('O won.');
    else if (state.winner === 3n) parts.push('The match is a draw. A draw returns both amounts and does not take the fee.');
    else parts.push('The winner is not recorded.');
    parts.push(`The board is ${state.board}.`);
    if (state.winner === 1n || state.winner === 2n) {
      const kept = formatUnitsKas(state.feeUnits);
      if (kept) parts.push(`The fee kept in the coin is ${kept}.`);
    }
  } else if (state.phase === 3n) {
    parts.push('A withdraw keeps at least 0.1%; closing takes 100% once nothing is live or locked.');
  }
  return parts.join(' ');
}


function fitsMul(left, right) {
  if (left < 0n || right < 0n) return null;
  if (left !== 0n && right > I64_MAX / left) return null;
  return left * right;
}

function readFirst(raw, groups, min = 0n) {
  for (const keys of groups) {
    if (hasField(raw, keys)) return readI64(raw, keys, min);
  }
  return null;
}

function lastFeeZero(raw, feeUnits) {
  if (feeUnits !== 0n) return false;
  if (!hasField(raw, ['nH', 'n_h']) || !hasField(raw, ['nB', 'n_b']) || !hasField(raw, ['claimed'])) return false;
  const nH = readI64(raw, ['nH', 'n_h']);
  const nB = readI64(raw, ['nB', 'n_b']);
  const claimed = readI64(raw, ['claimed']);
  if (nH == null || nB == null || claimed == null) return null;
  const count = fitsAdd(nH, nB);
  const nextClaimed = fitsAdd(claimed, 1n);
  if (count == null || nextClaimed == null) return null;
  return nextClaimed === count;
}

/** Units the pay entry owes. A nearest cent pay stays off when a supplied score breaks the listed rule, or when its fee is outside 0 through 5000. A missing score stays quoted. A price line pay is not refused only because the fee is above 5000. This does not build a transaction. */
export function eventPayQuote(raw = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const feePresent = hasField(raw, ['coinFeeBps', 'coin_fee_bps', 'feeBps', 'fee_bps']);
  const feeRead = listedFeeBps(raw);
  if (feePresent && (feeRead == null || feeRead > 10000n)) return null;
  if (raw.shape === 'price_line') {
    const phase = readI64(raw, ['phase']);
    if (phase !== 3n && phase !== 4n) return null;
    const amount = readFirst(raw, [['receiptAmount', 'receipt_amount'], ['amountUnits', 'amount_units', 'amount']]);
    if (amount == null) return null;
    if (phase === 4n) {
      const owedSompi = unitsToSompi(amount);
      if (owedSompi == null) return null;
      return {
        shape: 'price_line',
        refund: true,
        matchesResult: false,
        owedUnits: amount,
        owedSompi,
        feeUnits: 0n,
        keptUnits: 0n,
        sharedUnits: 0n,
        takesRemainder: lastFeeZero(raw, 0n),
      };
    }
    const propSide = readI64(raw, ['propSide', 'prop_side'], -1n);
    if (propSide !== 0n && propSide !== 1n) return null;
    const totalH = readI64(raw, ['totalH', 'total_h']);
    const totalB = readI64(raw, ['totalB', 'total_b']);
    const keepBps = readI64(raw, ['keepBps', 'keep_bps']);
    if (totalH == null || totalB == null || keepBps == null || keepBps > 10000n) return null;
    const side = readFirst(raw, [['receiptSide', 'receipt_side'], ['side']]);
    if (side !== 0n && side !== 1n) return null;
    if (feeRead == null) return null;
    const feeBps = feeRead;
    const totalW = propSide === 0n ? totalH : totalB;
    const totalO = propSide === 0n ? totalB : totalH;
    let owed = amount;
    let keptUnits = 0n;
    let feeUnits = 0n;
    let sharedUnits = 0n;
    if (totalW > 0n) {
      const keptMul = fitsMul(totalO, keepBps);
      const feeMul = fitsMul(totalO, feeBps);
      if (keptMul == null || feeMul == null) return null;
      keptUnits = keptMul / 10000n;
      feeUnits = feeMul / 10000n;
      const reserved = fitsAdd(keptUnits, feeUnits);
      if (reserved == null || reserved > totalO) return null;
      sharedUnits = totalO - reserved;
      if (side === propSide) {
        const shareMul = fitsMul(amount, sharedUnits);
        if (shareMul == null) return null;
        const bonus = shareMul / totalW;
        const next = fitsAdd(amount, bonus);
        if (next == null) return null;
        owed = next;
      } else {
        const backMul = fitsMul(amount, keepBps);
        if (backMul == null) return null;
        owed = backMul / 10000n;
      }
    }
    const owedSompi = unitsToSompi(owed);
    if (owedSompi == null) return null;
    const takesRemainder = lastFeeZero(raw, feeUnits);
    if (takesRemainder == null) return null;
    return {
      shape: 'price_line',
      refund: false,
      matchesResult: side === propSide,
      owedUnits: owed,
      owedSompi,
      feeUnits,
      keptUnits,
      sharedUnits,
      takesRemainder,
    };
  }
  if (raw.shape === 'price_guess') {
    if (feeRead == null) return null;
    // A nearest cent pay uses the listed scores when they are supplied. A price line pay does not.
    if (!guessListedSchedule(raw)) return null;
    // The pay entry calls the listed rule, so a fee outside 0 through 5000 stays off.
    if (feeRead > 5000n) return null;
    const feeBps = feeRead;
    const pool = readI64(raw, ['pool', 'poolUnits', 'pool_units']);
    if (pool == null) return null;
    if (hasField(raw, ['bestSet', 'best_set'])) {
      const bestSet = readI64(raw, ['bestSet', 'best_set']);
      if (bestSet !== 1n) return null;
    }
    // The pay entry runs once the price is attested. A missing phase stays quoted.
    const phase = optionalScore(raw, ['phase']);
    if (phase === null || (phase !== undefined && phase !== 2n)) return null;
    // The coin must equal the pool. A missing coin stays quoted.
    const coin = optionalScore(raw, ['coinSompi', 'coin_sompi']);
    if (coin === null) return null;
    if (coin !== undefined) {
      const poolSompi = unitsToSompi(pool);
      if (poolSompi == null || coin !== poolSompi) return null;
    }
    const feeMul = fitsMul(pool, feeBps);
    if (feeMul == null) return null;
    const feeUnits = feeMul / 10000n;
    if (feeUnits > pool) return null;
    const payUnits = pool - feeUnits;
    const paySompi = unitsToSompi(payUnits);
    const feeSompi = unitsToSompi(feeUnits);
    if (paySompi == null || feeSompi == null) return null;
    return {
      shape: 'price_guess',
      payUnits,
      paySompi,
      feeUnits,
      feeSompi,
      receiptSompi: DEPOSIT_RECEIPT_SOMPI,
    };
  }
  return null;
}

export function eventPaySentence(quote) {
  if (!quote) return '';
  if (quote.shape === 'price_line') {
    const paid = formatUnitsKas(quote.owedUnits);
    if (!paid) return '';
    const extra = quote.takesRemainder
      ? ' This is the last receipt and the fee is 0, so this pay also takes the KAS still on the coin.'
      : '';
    if (quote.refund) return `This receipt is paid ${paid}.${extra}`;
    const where = quote.matchesResult ? 'on the side that matches the result' : 'on the other side';
    return `This receipt is ${where}. It is paid ${paid}.${extra}`;
  }
  if (quote.shape === 'price_guess') {
    const paid = formatUnitsKas(quote.payUnits);
    const kept = formatUnitsKas(quote.feeUnits);
    if (!paid || !kept) return '';
    return `The recorded guess is paid ${paid}. The coin keeps ${kept}. Any other receipt returns 0.5 KAS.`;
  }
  return '';
}


const CENT_E8 = 1000000n;
const HALF_E8 = 500000n;

function centWord(n) {
  return n === 1n ? '1 cent' : `${n} cents`;
}

/** Half up, matching the nearest cent entry. This does not read a price feed. */
export function eventNearestCent(priceE8) {
  const price = asI64(priceE8);
  if (price == null || price > I64_MAX - HALF_E8) return null;
  const cents = (price + HALF_E8) / CENT_E8;
  if (cents > GUESS_MAX_CENTS) return null;
  return cents;
}

export function eventNearestCentSentence(priceE8) {
  const price = asI64(priceE8);
  const cents = eventNearestCent(priceE8);
  if (price == null || cents == null) return '';
  return `${price} e8 rounds to ${centWord(cents)}.`;
}

/** A missing receipt amount stays quoted. A supplied amount below 1 KAS stays off. */
function suppliedMoveAmount(raw) {
  return optionalScore(raw, ['receiptAmount', 'receipt_amount', 'amountUnits', 'amount_units', 'amount']);
}

/** Whether a guess would replace the recorded one. A supplied score that breaks the listed rule stays off. A missing score stays quoted. A supplied receipt amount below 1 KAS stays off. A missing amount stays quoted. A supplied receipt coin that is not 0.5 KAS stays off. A missing receipt coin stays quoted. A supplied fee outside 0 through 5000 stays off. A missing fee stays quoted. A supplied state coin that does not equal the pool stays off. A missing coin stays quoted. A missing pool stays quoted. This does not build a transaction. */
export function eventGuessCloser(raw = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || raw.shape !== 'price_guess') return null;
  if (!guessListedSchedule(raw)) return null;
  // The improve entry uses the listed fee. A missing fee stays quoted.
  if (!suppliedFeeWithinCap(raw)) return null;
  const amount = suppliedMoveAmount(raw);
  if (amount === null || (amount !== undefined && amount < DEPOSIT_MIN_UNITS)) return null;
  // The improve entry spends a 0.5 KAS receipt coin. A missing receipt coin stays quoted.
  const receipt = optionalScore(raw, ['receiptSompi', 'receipt_sompi']);
  if (receipt === null || (receipt !== undefined && receipt !== DEPOSIT_RECEIPT_SOMPI)) return null;
  // The improve entry requires the state coin to equal the pool. A missing coin stays quoted.
  const poolMatch = suppliedPoolMatch(raw);
  if (poolMatch !== true) return null;
  const cents = readFirst(raw, [['guessCents', 'guess_cents'], ['cents']]);
  const settled = readI64(raw, ['settled'], -1n);
  const bestSet = readI64(raw, ['bestSet', 'best_set']);
  if (cents == null || settled == null || bestSet == null) return null;
  if (cents > GUESS_MAX_CENTS || settled < 0n || settled > GUESS_MAX_CENTS) return null;
  if (bestSet !== 0n && bestSet !== 1n) return null;
  let bestDistance = 0n;
  if (bestSet === 1n) {
    const distance = readI64(raw, ['bestDistance', 'best_distance']);
    if (distance == null || distance > GUESS_MAX_CENTS) return null;
    bestDistance = distance;
  }
  const gap = cents >= settled ? cents - settled : settled - cents;
  let ready = true;
  if (hasField(raw, ['phase'])) {
    const phase = readI64(raw, ['phase']);
    if (phase == null) return null;
    ready = phase === 2n;
  }
  const ahead = bestSet === 0n || gap < bestDistance;
  const tie = bestSet === 1n && gap === bestDistance;
  return {
    shape: 'price_guess',
    cents,
    settled,
    gap,
    bestSet,
    bestDistance,
    ready,
    replaces: ready && ahead,
    tie: ready && tie,
  };
}

export function eventGuessCloserSentence(quote) {
  if (!quote || quote.shape !== 'price_guess') return '';
  if (!quote.ready) return 'This comparison waits until the price is attested.';
  const head = `This guess of ${centWord(quote.cents)} is ${centWord(quote.gap)} from the attested ${centWord(quote.settled)}.`;
  if (quote.bestSet === 0n) return `${head} It becomes the recorded guess.`;
  if (quote.replaces) return `${head} It replaces the recorded guess.`;
  if (quote.tie) return `${head} It ties the recorded guess, so the recorded guess stays.`;
  return `${head} The recorded guess stays.`;
}


function line3(a, b, c) {
  if (a === 1n && b === 1n && c === 1n) return 1n;
  if (a === 2n && b === 2n && c === 2n) return 2n;
  return 0n;
}

function pickMark(left, right) {
  return left === 0n ? right : left;
}

function boardWinner(cells) {
  const [n0, n1, n2, n3, n4, n5, n6, n7, n8] = cells;
  const lines = [
    line3(n0, n1, n2), line3(n3, n4, n5), line3(n6, n7, n8),
    line3(n0, n3, n6), line3(n1, n4, n7), line3(n2, n5, n8),
    line3(n0, n4, n8), line3(n2, n4, n6),
  ];
  return lines.reduce((acc, line) => pickMark(acc, line), 0n);
}

function refusedMove(reason, cell) {
  return { accepted: false, reason, ...(cell == null ? {} : { cell }) };
}

/** Next coin a tic tac toe cell would write. This does not build a transaction. */
export function eventMatchMove(raw = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || raw.shape !== 'tictactoe') return null;
  if (!hasField(raw, ['cell'])) return null;
  const cell = readI64(raw, ['cell']);
  const coin = eventMatchRead(raw);
  if (cell == null || coin == null) return null;
  if (cell > 8n) return refusedMove('range', cell);
  if (coin.phase !== 1n) return refusedMove('phase', cell);
  if (!coin.listed) return refusedMove('listed', cell);
  if (!coin.coinMatches) return refusedMove('coin', cell);
  if (coin.turn !== 1n && coin.turn !== 2n) return refusedMove('turn', cell);
  if (coin.moves >= 9n) return refusedMove('full', cell);
  if (coin.cells[Number(cell)] !== 0n) return refusedMove('taken', cell);
  const cells = coin.cells.slice();
  cells[Number(cell)] = coin.turn;
  const winner = boardWinner(cells);
  if (winner !== 0n && winner !== coin.turn) return refusedMove('line', cell);
  let nextPhase = 1n;
  let nextWinner = 0n;
  let nextTurn = coin.turn === 2n ? 1n : 2n;
  const nextMoves = coin.moves + 1n;
  if (winner === coin.turn) {
    nextPhase = 2n;
    nextWinner = coin.turn;
    nextTurn = coin.turn;
  }
  if (winner === 0n && nextMoves === 9n) {
    nextPhase = 2n;
    nextWinner = 3n;
  }
  return {
    accepted: true,
    cell,
    turn: coin.turn,
    nextPhase,
    nextTurn,
    nextMoves,
    nextWinner,
    cells,
    board: boardText(cells),
  };
}

export function eventMatchMoveSentence(move) {
  if (!move) return '';
  if (!move.accepted) {
    if (move.reason === 'taken') return 'That cell is taken, so this move is refused.';
    if (move.reason === 'phase') return 'This move waits until the coin is live.';
    if (move.reason === 'coin') return 'The coin value must equal twice the amount.';
    if (move.reason === 'listed') return 'It is not listed, so this move is refused.';
    if (move.reason === 'range') return 'That cell is not on the board.';
    if (move.reason === 'full') return 'The board is full, so this move is refused.';
    return 'This move is refused.';
  }
  const seat = move.turn === 1n ? 'X' : 'O';
  const played = `${seat} plays cell ${move.cell}.`;
  if (move.nextWinner === 1n || move.nextWinner === 2n) {
    return `${played} ${seat} won. The board is ${move.board}`;
  }
  if (move.nextWinner === 3n) {
    return `${played} The match is a draw. The board is ${move.board}`;
  }
  const next = move.nextTurn === 1n ? 'X' : 'O';
  return `${played} ${next} is to move. The board is ${move.board}`;
}

function refusedJoin(reason) {
  return { accepted: false, reason };
}

/** Next coin a second person would write by matching the amount. This does not build a transaction. */
export function eventMatchJoin(raw = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || raw.shape !== 'tictactoe') return null;
  if (!hasField(raw, ['joiner', 'joinerPk', 'joiner_pk'])) return null;
  const joiner = readHex(raw, ['joiner', 'joinerPk', 'joiner_pk']);
  const coin = eventMatchRead(raw);
  if (joiner == null || coin == null) return null;
  if (!coin.listed) return refusedJoin('listed');
  if (coin.phase !== 0n) return refusedJoin('phase');
  if (coin.turn !== 1n || coin.moves !== 0n || coin.winner !== 0n) return refusedJoin('waiting');
  if (!coin.coinMatches) return refusedJoin('coin');
  if (!coin.xPk) return refusedJoin('seat');
  if (joiner === coin.xPk) return refusedJoin('same');
  const poolUnits = fitsAdd(coin.amountUnits, coin.amountUnits);
  const nextCoinSompi = poolUnits == null ? null : unitsToSompi(poolUnits);
  if (nextCoinSompi == null) return null;
  return {
    accepted: true,
    amountUnits: coin.amountUnits,
    nextPhase: 1n,
    nextTurn: 1n,
    nextMoves: 0n,
    nextWinner: 0n,
    nextCoinSompi,
    inputs: 2,
    outputs: 1,
    board: '.........',
    joinDeadline: coin.joinDeadline,
  };
}

export function eventMatchJoinSentence(join) {
  if (!join) return '';
  if (!join.accepted) {
    if (join.reason === 'same') return 'The second person must use a different key.';
    if (join.reason === 'phase') return 'This join waits until the coin is waiting.';
    if (join.reason === 'coin') return 'The coin value must equal the amount.';
    if (join.reason === 'listed') return 'It is not listed, so a second person cannot join.';
    if (join.reason === 'waiting') return 'This coin is not waiting for a second person.';
    if (join.reason === 'seat') return 'The opener key is not on this page, so this join is refused.';
    return 'This join is refused.';
  }
  const amount = formatUnitsKas(join.amountUnits);
  const pool = formatUnitsKas(join.amountUnits + join.amountUnits);
  if (!amount || !pool) return '';
  return `A second person joins by matching ${amount}. The next coin is live and holds ${pool}. The board is ${join.board} and X is to move. A join can still match the amount after block score ${join.joinDeadline} until a refund.`;
}

function refusedClaim(reason) {
  return { accepted: false, reason };
}

/** What a finished tic tac toe coin pays. This does not build a transaction. */
export function eventMatchClaim(raw = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || raw.shape !== 'tictactoe') return null;
  const coin = eventMatchRead(raw);
  if (coin == null || coin.phase !== 2n) return null;
  if (!coin.listed) return refusedClaim('listed');
  if (coin.winner !== 1n && coin.winner !== 2n && coin.winner !== 3n) return refusedClaim('winner');
  if (!coin.coinMatches) return refusedClaim('coin');
  const poolUnits = fitsAdd(coin.amountUnits, coin.amountUnits);
  if (poolUnits == null) return null;
  if (coin.feeBps > I64_MAX / poolUnits) return null;
  const listedFee = (poolUnits * coin.feeBps) / 10000n;
  if (coin.winner === 3n) {
    return {
      accepted: true,
      winner: 3n,
      eachUnits: coin.amountUnits,
      feeUnits: 0n,
      takesFee: false,
      outputs: 2,
      nextPhase: null,
    };
  }
  const payUnits = poolUnits - listedFee;
  if (payUnits < 0n) return null;
  const feeSompi = unitsToSompi(listedFee);
  const paySompi = unitsToSompi(payUnits);
  if (feeSompi == null || paySompi == null) return null;
  const takesFee = listedFee > 0n;
  return {
    accepted: true,
    winner: coin.winner,
    payUnits,
    feeUnits: listedFee,
    takesFee,
    outputs: takesFee ? 2 : 1,
    nextPhase: takesFee ? 3n : null,
    feeSompi,
    paySompi,
  };
}

export function eventMatchClaimSentence(claim) {
  if (!claim) return '';
  if (!claim.accepted) {
    if (claim.reason === 'listed') return 'It is not listed, so this claim is refused.';
    if (claim.reason === 'winner') return 'The winner is not recorded, so this claim is refused.';
    if (claim.reason === 'coin') return 'The coin value must equal twice the amount.';
    return 'This claim is refused.';
  }
  if (claim.winner === 3n) {
    const each = formatUnitsKas(claim.eachUnits);
    if (!each) return '';
    return `The match is a draw. Each person is returned ${each}. A draw does not take the fee.`;
  }
  const seat = seatName(claim.winner);
  const paid = formatUnitsKas(claim.payUnits);
  if (!seat || !paid) return '';
  if (!claim.takesFee) return `${seat} is paid ${paid}. No fee stays in the coin.`;
  const kept = formatUnitsKas(claim.feeUnits);
  if (!kept) return '';
  return `${seat} is paid ${paid}. The coin keeps ${kept}.`;
}

function refusedRefund(reason, extra = {}) {
  return { accepted: false, reason, ...extra };
}

/** What a waiting tic tac toe coin returns once the block score is reached. This does not build a transaction. */
export function eventMatchRefund(raw = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || raw.shape !== 'tictactoe') return null;
  const daaKeys = ['daa', 'blockScore', 'block_score'];
  if (!hasField(raw, daaKeys)) return null;
  const daa = readI64(raw, daaKeys);
  const coin = eventMatchRead(raw);
  if (daa == null || coin == null) return null;
  if (!coin.listed) return refusedRefund('listed');
  if (coin.phase !== 0n) return refusedRefund('phase');
  if (!coin.coinMatches) return refusedRefund('coin');
  const returnSompi = unitsToSompi(coin.amountUnits);
  if (returnSompi == null) return null;
  if (daa < coin.joinDeadline) {
    return refusedRefund('early', {
      daa,
      joinDeadline: coin.joinDeadline,
      amountUnits: coin.amountUnits,
    });
  }
  return {
    accepted: true,
    daa,
    joinDeadline: coin.joinDeadline,
    amountUnits: coin.amountUnits,
    returnSompi,
    inputs: 1,
    outputs: 1,
  };
}

export function eventMatchRefundSentence(refund) {
  if (!refund) return '';
  if (!refund.accepted) {
    if (refund.reason === 'early') return `A refund waits until block score ${refund.joinDeadline}.`;
    if (refund.reason === 'phase') return 'This refund waits until the coin is waiting.';
    if (refund.reason === 'coin') return 'The coin value must equal the amount.';
    if (refund.reason === 'listed') return 'It is not listed, so a refund is refused.';
    return 'This refund is refused.';
  }
  const amount = formatUnitsKas(refund.amountUnits);
  if (!amount) return '';
  return `A refund returns ${amount} to the opener.`;
}

function resignRequested(raw) {
  if (!hasField(raw, ['resign'])) return false;
  const value = raw.resign;
  if (value === true || value === 1 || value === '1') return true;
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function refusedResign(reason) {
  return { accepted: false, reason };
}

function refusedTimeout(reason, extra = {}) {
  return { accepted: false, reason, ...extra };
}

function finishLive(coin) {
  const nextWinner = coin.turn === 1n ? 2n : 1n;
  const poolUnits = fitsAdd(coin.amountUnits, coin.amountUnits);
  const nextCoinSompi = poolUnits == null ? null : unitsToSompi(poolUnits);
  if (poolUnits == null || nextCoinSompi == null || nextCoinSompi !== coin.coinSompi) return null;
  return {
    accepted: true,
    turn: coin.turn,
    nextWinner,
    nextPhase: 2n,
    nextTurn: coin.turn,
    nextMoves: coin.moves,
    nextCoinSompi,
    poolUnits,
    board: coin.board,
    inputs: 1,
    outputs: 1,
  };
}

/** Next coin if the player to move resigns. This does not build a transaction. */
export function eventMatchResign(raw = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || raw.shape !== 'tictactoe') return null;
  if (!resignRequested(raw)) return null;
  const coin = eventMatchRead(raw);
  if (coin == null) return null;
  if (!coin.listed) return refusedResign('listed');
  if (coin.phase !== 1n) return refusedResign('phase');
  if (coin.turn !== 1n && coin.turn !== 2n) return refusedResign('turn');
  if (!coin.coinMatches) return refusedResign('coin');
  return finishLive(coin);
}

export function eventMatchResignSentence(resign) {
  if (!resign) return '';
  if (!resign.accepted) {
    if (resign.reason === 'phase') return 'This resign waits until the coin is live.';
    if (resign.reason === 'coin') return 'The coin value must equal twice the amount.';
    if (resign.reason === 'listed') return 'It is not listed, so this resign is refused.';
    if (resign.reason === 'turn') return 'The player to move is not recorded, so this resign is refused.';
    return 'This resign is refused.';
  }
  const seat = resign.turn === 1n ? 'X' : 'O';
  const other = resign.nextWinner === 1n ? 'X' : 'O';
  const pool = formatUnitsKas(resign.poolUnits);
  if (!pool) return '';
  return `${seat} resigns. ${other} won. The board stays ${resign.board} The coin stays ${pool}.`;
}

/** Next coin if the play score has passed. This does not build a transaction. */
export function eventMatchTimeout(raw = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || raw.shape !== 'tictactoe') return null;
  const keys = ['playDaa', 'play_daa'];
  if (!hasField(raw, keys)) return null;
  const playDaa = readI64(raw, keys);
  const coin = eventMatchRead(raw);
  if (playDaa == null || coin == null) return null;
  if (!coin.listed) return refusedTimeout('listed');
  if (coin.phase !== 1n) return refusedTimeout('phase');
  if (coin.turn !== 1n && coin.turn !== 2n) return refusedTimeout('turn');
  if (!coin.coinMatches) return refusedTimeout('coin');
  if (playDaa < coin.playDeadline) {
    return refusedTimeout('early', { playDeadline: coin.playDeadline, turn: coin.turn });
  }
  const done = finishLive(coin);
  if (done == null) return null;
  return { ...done, playDaa };
}

export function eventMatchTimeoutSentence(timeout) {
  if (!timeout) return '';
  if (!timeout.accepted) {
    if (timeout.reason === 'early') return `A timeout waits until block score ${timeout.playDeadline}.`;
    if (timeout.reason === 'phase') return 'This timeout waits until the coin is live.';
    if (timeout.reason === 'coin') return 'The coin value must equal twice the amount.';
    if (timeout.reason === 'listed') return 'It is not listed, so this timeout is refused.';
    if (timeout.reason === 'turn') return 'The player to move is not recorded, so this timeout is refused.';
    return 'This timeout is refused.';
  }
  const seat = timeout.turn === 1n ? 'X' : 'O';
  const other = timeout.nextWinner === 1n ? 'X' : 'O';
  const pool = formatUnitsKas(timeout.poolUnits);
  if (!pool) return '';
  return `${other} won because ${seat} did not move. The board stays ${timeout.board} The coin stays ${pool}.`;
}

function cancelRequested(raw) {
  if (!hasField(raw, ['cancel'])) return false;
  const value = raw.cancel;
  if (value === true || value === 1 || value === '1') return true;
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function refusedCancel(reason) {
  return { accepted: false, reason };
}

/** What a waiting tic tac toe coin returns when the opener cancels. This does not build a transaction. */
export function eventMatchCancel(raw = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || raw.shape !== 'tictactoe') return null;
  if (!cancelRequested(raw)) return null;
  const coin = eventMatchRead(raw);
  if (coin == null) return null;
  if (!coin.listed) return refusedCancel('listed');
  if (coin.phase !== 0n) return refusedCancel('phase');
  if (!coin.coinMatches) return refusedCancel('coin');
  const returnSompi = unitsToSompi(coin.amountUnits);
  if (returnSompi == null) return null;
  return {
    accepted: true,
    amountUnits: coin.amountUnits,
    returnSompi,
    inputs: 1,
    outputs: 1,
  };
}

export function eventMatchCancelSentence(cancel) {
  if (!cancel) return '';
  if (!cancel.accepted) {
    if (cancel.reason === 'phase') return 'This cancel waits until the coin is waiting.';
    if (cancel.reason === 'coin') return 'The coin value must equal the amount.';
    if (cancel.reason === 'listed') return 'It is not listed, so this cancel is refused.';
    return 'This cancel is refused.';
  }
  const amount = formatUnitsKas(cancel.amountUnits);
  if (!amount) return '';
  return `The opener cancels. The coin returns ${amount} to the opener.`;
}

export const TIC_OWNER_SENTENCE = 'Only the creator can take the fee left in the coin: up to 99.9% keeps the coin, 100% closes it.';
export const GUESS_OWNER_SENTENCE = 'Only the creator can take the fee left in the coin after the pay entry: up to 99.9% keeps the pool, 100% closes it.';

function formatSompiKas(sompi) {
  if (typeof sompi !== 'bigint' || sompi < 0n) return '';
  const whole = sompi / 100000000n;
  const frac = (sompi % 100000000n).toString().padStart(8, '0').replace(/0+$/, '');
  return frac ? `${whole}.${frac} KAS` : `${whole} KAS`;
}

function refusedFee(reason) {
  return { accepted: false, reason };
}

/** What the owner must leave in a tic tac toe fee coin. This does not build a transaction. */
export function eventMatchFeeClaim(raw = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || raw.shape !== 'tictactoe') return null;
  const coin = eventMatchRead(raw);
  if (coin == null || coin.phase !== 3n) return null;
  if (!coin.listed) return refusedFee('listed');
  if (coin.coinSompi <= 1n) return refusedFee('small');
  const split = ownerClaimSompi(coin.coinSompi);
  if (split == null || split.leave <= 0n || split.claim <= 0n || split.leave >= coin.coinSompi) return refusedFee('small');
  return {
    accepted: true,
    coinSompi: coin.coinSompi,
    leaveSompi: split.leave,
    claimSompi: split.claim,
    nextPhase: 3n,
    inputs: 1,
    outputs: 2,
  };
}

export function eventMatchFeeClaimSentence(claim) {
  if (!claim) return '';
  if (!claim.accepted) {
    if (claim.reason === 'listed') return 'It is not listed, so the owner cannot claim.';
    if (claim.reason === 'small') return 'This coin is too small for the owner to claim.';
    return 'This owner claim is refused.';
  }
  const held = formatSompiKas(claim.coinSompi);
  const leave = formatSompiKas(claim.leaveSompi);
  const take = formatSompiKas(claim.claimSompi);
  if (!held || !leave || !take) return '';
  return `This fee coin holds ${held}. The owner must leave at least ${leave} and can take at most ${take}.`;
}

function optionalScore(raw, keys) {
  if (!raw || typeof raw !== 'object') return undefined;
  let found;
  for (const key of keys) {
    if (!Object.prototype.hasOwnProperty.call(raw, key)) continue;
    const value = raw[key];
    if (value == null || (typeof value === 'string' && value.trim() === '')) continue;
    const n = readI64({ [key]: value }, [key]);
    if (n == null) return null;
    if (found !== undefined && found !== n) return null;
    found = n;
  }
  return found;
}

/** Supplied scores must match the listed rule. A missing score stays quoted. */
function guessListedSchedule(raw) {
  const close = optionalScore(raw, ['closeDaa', 'close_daa']);
  const attest = optionalScore(raw, ['attestDaa', 'attest_daa']);
  const finalize = optionalScore(raw, ['finalizeDaa', 'finalize_daa']);
  if (close === null || attest === null || finalize === null) return false;
  if (close !== undefined && attest !== undefined) {
    const sum = fitsAdd(close, BigInt(DAY_DAA));
    if (sum == null || attest !== sum) return false;
  }
  if (attest !== undefined && finalize !== undefined && finalize <= attest) return false;
  return true;
}

function writtenFeePercent(raw) {
  if (!raw || typeof raw !== 'object') return false;
  const pct = raw.fee_percent ?? raw.feePercent;
  if (pct == null || typeof pct === 'boolean') return false;
  const text = typeof pct === 'string' ? pct.trim() : pct;
  return text !== '';
}

/** A coin fee wins. A written bps value wins. A written percent is used only when no bps value is written. */
function listedFeeBps(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const feeKeys = hasField(raw, ['coinFeeBps', 'coin_fee_bps'])
    ? ['coinFeeBps', 'coin_fee_bps']
    : ['feeBps', 'fee_bps'];
  if (hasField(raw, feeKeys)) return readI64(raw, feeKeys);
  const pct = resolveFeeBps(raw);
  if (pct == null) return null;
  return BigInt(pct);
}

function guessFeeBps(raw) {
  return listedFeeBps(raw);
}

/** A missing coin or a missing pool stays quoted. A supplied pair that does not match stays off. */
function suppliedPoolMatch(raw) {
  const pool = optionalScore(raw, ['pool', 'poolUnits', 'pool_units']);
  const coin = optionalScore(raw, ['coinSompi', 'coin_sompi']);
  if (pool === null || coin === null) return null;
  if (pool === undefined || coin === undefined) return true;
  const poolSompi = unitsToSompi(pool);
  if (poolSompi == null) return false;
  return coin === poolSompi;
}

/** A missing fee stays quoted. A supplied fee outside 0 through 5000 stays off. The coin fee wins. */
function suppliedFeeWithinCap(raw) {
  const feeKeys = hasField(raw, ['coinFeeBps', 'coin_fee_bps'])
    ? ['coinFeeBps', 'coin_fee_bps']
    : ['feeBps', 'fee_bps'];
  if (!hasField(raw, feeKeys) && !writtenFeePercent(raw)) return true;
  const fee = listedFeeBps(raw);
  return fee != null && fee <= BigInt(FEE_BPS_MAX);
}

/** What the owner must leave in a nearest cent fee coin. This does not build a transaction. */
export function eventGuessFeeClaim(raw = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || raw.shape !== 'price_guess') return null;
  const named = phaseOf(raw, GUESS_PHASES);
  if (named == null || named.phase !== 3n) return null;
  const feeBps = guessFeeBps(raw);
  if (feeBps == null || feeBps > 5000n || !guessListedSchedule(raw)) return refusedFee('listed');
  const coin = readI64(raw, ['coinSompi', 'coin_sompi']);
  if (coin == null) return null;
  if (coin <= 1n) return refusedFee('small');
  const split = ownerClaimSompi(coin);
  if (split == null || split.leave <= 0n || split.claim <= 0n || split.leave >= coin) return refusedFee('small');
  return {
    accepted: true,
    coinSompi: coin,
    leaveSompi: split.leave,
    claimSompi: split.claim,
    nextPhase: 3n,
    inputs: 1,
    outputs: 2,
  };
}

export function eventGuessFeeClaimSentence(claim) {
  return eventMatchFeeClaimSentence(claim);
}

/** What the pay entry leaves in the next coin. This does not build a transaction. */
export function eventGuessFinalize(raw = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || raw.shape !== 'price_guess') return null;
  if (!hasField(raw, ['finalizeDaa', 'finalize_daa'])) return null;
  const finalizeDaa = readI64(raw, ['finalizeDaa', 'finalize_daa']);
  const daa = readI64(raw, ['daa', 'blockScore', 'block_score']);
  if (finalizeDaa == null || daa == null) return null;
  const named = phaseOf(raw, GUESS_PHASES);
  if (named == null || named.phase === 3n) return null;
  const mark = { finalizeDaa };
  if (named.phase !== 2n) return { accepted: false, reason: 'phase', ...mark };
  if (!hasField(raw, ['bestSet', 'best_set'])) return null;
  const bestSet = readI64(raw, ['bestSet', 'best_set']);
  if (bestSet == null) return null;
  if (bestSet !== 1n) return { accepted: false, reason: 'record', ...mark };
  const feeBps = guessFeeBps(raw);
  if (feeBps == null || feeBps > 5000n || !guessListedSchedule(raw)) return { accepted: false, reason: 'listed', ...mark };
  const pool = readI64(raw, ['pool', 'poolUnits', 'pool_units']);
  const coin = readI64(raw, ['coinSompi', 'coin_sompi']);
  if (pool == null || coin == null) return null;
  const poolSompi = unitsToSompi(pool);
  const feeMul = fitsMul(pool, feeBps);
  if (poolSompi == null || feeMul == null) return null;
  const feeUnits = feeMul / 10000n;
  if (feeUnits > pool) return null;
  const payUnits = pool - feeUnits;
  const paySompi = unitsToSompi(payUnits);
  const feeSompi = unitsToSompi(feeUnits);
  if (paySompi == null || feeSompi == null) return null;
  if (coin !== poolSompi) return { accepted: false, reason: 'coin', ...mark };
  if (daa < finalizeDaa) return { accepted: false, reason: 'early', ...mark };
  return {
    accepted: true,
    finalizeDaa,
    payUnits,
    paySompi,
    feeUnits,
    feeSompi,
    nextCoinSompi: feeSompi,
    nextPhase: 3n,
    inputs: 1,
    outputs: 2,
  };
}

export function eventGuessFinalizeSentence(quote) {
  if (!quote) return '';
  if (!quote.accepted) {
    if (quote.reason === 'early') return `This pay waits until block score ${quote.finalizeDaa}.`;
    if (quote.reason === 'phase') return 'This pay waits until the price is attested.';
    if (quote.reason === 'record') return 'This pay waits until a guess is recorded.';
    if (quote.reason === 'coin') return 'The coin value must equal the pool.';
    if (quote.reason === 'listed') return 'It is not listed, so this pay is refused.';
    return 'This pay is refused.';
  }
  const paid = formatUnitsKas(quote.payUnits);
  const kept = formatSompiKas(quote.nextCoinSompi);
  if (!paid || kept === '') return '';
  return `The recorded guess is paid ${paid}. The next coin holds ${kept}.`;
}

function releaseAsked(raw) {
  const mark = raw.release;
  return mark === true || mark === 1 || mark === '1' || (mark && typeof mark === 'object' && !Array.isArray(mark));
}

/** What a receipt returns after the pay entry. This does not build a transaction. */
export function eventGuessRelease(raw = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || raw.shape !== 'price_guess') return null;
  if (!releaseAsked(raw)) return null;
  const named = phaseOf(raw, GUESS_PHASES);
  if (named == null) return null;
  const feeBps = guessFeeBps(raw);
  if (feeBps == null || feeBps > 5000n || !guessListedSchedule(raw)) return { accepted: false, reason: 'listed' };
  if (named.phase !== 3n) return { accepted: false, reason: 'phase' };
  const pool = readI64(raw, ['pool', 'poolUnits', 'pool_units']);
  const coin = readI64(raw, ['coinSompi', 'coin_sompi']);
  if (pool == null || coin == null) return null;
  const feeMul = fitsMul(pool, feeBps);
  if (feeMul == null) return null;
  const feeUnits = feeMul / 10000n;
  if (feeUnits > pool) return null;
  const feeSompi = unitsToSompi(feeUnits);
  if (feeSompi == null) return null;
  if (coin !== feeSompi) return { accepted: false, reason: 'coin' };
  if (!hasField(raw, ['receiptSompi', 'receipt_sompi'])) return { accepted: false, reason: 'receipt' };
  const receipt = readI64(raw, ['receiptSompi', 'receipt_sompi']);
  if (receipt == null || receipt !== DEPOSIT_RECEIPT_SOMPI) return { accepted: false, reason: 'receipt' };
  return {
    accepted: true,
    receiptSompi: receipt,
    nextCoinSompi: feeSompi,
    nextPhase: 3n,
    inputs: 2,
    outputs: 2,
    authOutputs: 1,
  };
}

export function eventGuessReleaseSentence(quote) {
  if (!quote) return '';
  if (!quote.accepted) {
    if (quote.reason === 'phase') return 'This release waits until the pay entry leaves the fee in the coin.';
    if (quote.reason === 'coin') return 'The fee coin must hold the fee.';
    if (quote.reason === 'receipt') return 'The receipt coin must be 0.5 KAS.';
    if (quote.reason === 'listed') return 'It is not listed, so this release is refused.';
    return 'This release is refused.';
  }
  const kept = formatSompiKas(quote.nextCoinSompi);
  if (kept === '') return '';
  return `The receipt returns 0.5 KAS. The fee coin stays ${kept}.`;
}

/** When entries stop. This does not build a transaction. */
export function eventGuessSeal(raw = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || raw.shape !== 'price_guess') return null;
  if (!hasField(raw, ['closeDaa', 'close_daa'])) return null;
  const closeDaa = readI64(raw, ['closeDaa', 'close_daa']);
  const daa = readI64(raw, ['daa', 'blockScore', 'block_score']);
  if (closeDaa == null || daa == null) return null;
  const named = phaseOf(raw, GUESS_PHASES);
  if (named == null || named.phase !== 0n) return null;
  const feeBps = guessFeeBps(raw);
  if (feeBps == null || feeBps > 5000n || !guessListedSchedule(raw)) return { accepted: false, reason: 'listed', closeDaa };
  const coin = readI64(raw, ['coinSompi', 'coin_sompi']);
  if (coin == null) return null;
  if (daa < closeDaa) return { accepted: false, reason: 'early', closeDaa };
  return {
    accepted: true,
    closeDaa,
    nextCoinSompi: coin,
    nextPhase: 1n,
    inputs: 1,
    outputs: 1,
    authOutputs: 1,
  };
}

export function eventGuessSealSentence(quote) {
  if (!quote) return '';
  if (!quote.accepted) {
    if (quote.reason === 'early') return `Entries stay open until block score ${quote.closeDaa}.`;
    if (quote.reason === 'listed') return 'It is not listed, so entries cannot stop.';
    return 'Entries cannot stop.';
  }
  const kept = formatSompiKas(quote.nextCoinSompi);
  if (kept === '') return '';
  return `Entries stop at block score ${quote.closeDaa}. The coin stays ${kept}.`;
}

function canonicalDigits(value) {
  if (typeof value !== 'string' || !/^[0-9]{1,12}$/.test(value)) return null;
  if (value.length > 1 && value.startsWith('0')) return null;
  return { text: value, value: BigInt(value) };
}

function suppliedRoundSig(raw) {
  const value = firstPresent(raw, ['roundSig', 'round_sig']);
  if (value === undefined) return null;
  if (typeof value !== 'string') return false;
  const hex = value.trim().replace(/^0x/i, '').toLowerCase();
  if (!/^[0-9a-f]{128}$/.test(hex)) return false;
  return hex;
}

function koracleRoundOk(raw, price) {
  const sig = suppliedRoundSig(raw);
  if (sig == null) return { checked: false };
  if (sig === false || typeof price !== 'bigint') return { checked: true, ok: false };
  const pk = readHex(raw, ['koraclePk', 'koracle_pk']);
  const priceField = canonicalDigits(firstPresent(raw, ['priceText', 'price_text']));
  const confField = canonicalDigits(firstPresent(raw, ['confText', 'conf_text']));
  const tsField = canonicalDigits(firstPresent(raw, ['tsText', 'ts_text']));
  const roundField = canonicalDigits(firstPresent(raw, ['roundText', 'round_text']));
  const resolveTs = readI64(raw, ['resolveTs', 'resolve_ts']);
  const resolveWindow = readI64(raw, ['resolveWindow', 'resolve_window']);
  if (pk == null || priceField == null || confField == null || tsField == null || roundField == null) {
    return { checked: true, ok: false };
  }
  if (priceField.value !== price) return { checked: true, ok: false };
  if (hasField(raw, ['roundTs', 'round_ts'])) {
    const roundTs = readI64(raw, ['roundTs', 'round_ts']);
    if (roundTs == null || tsField.value !== roundTs) return { checked: true, ok: false };
  }
  if (resolveTs == null || resolveWindow == null) return { checked: true, ok: false };
  const end = fitsAdd(resolveTs, resolveWindow);
  if (end == null || tsField.value < resolveTs || tsField.value > end) {
    return { checked: true, ok: false };
  }
  const message = `koracle-price:v2:KAS-USD:${priceField.text}:${confField.text}:${tsField.text}:${roundField.text}`;
  try {
    assertSchnorrVerifies(sig, blake2b(new TextEncoder().encode(message), { dkLen: 32 }), pk, 'round');
  } catch {
    return { checked: true, ok: false };
  }
  return { checked: true, ok: true };
}

function withRound(raw, price, quote) {
  const round = koracleRoundOk(raw, price);
  if (!round.checked) return quote;
  if (!round.ok) return { accepted: false, reason: 'round' };
  return { ...quote, roundChecked: true };
}

/** The cent written when the price is attested. This does not build a transaction. */
export function eventGuessAttest(raw = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || raw.shape !== 'price_guess') return null;
  if (!hasField(raw, ['attestDaa', 'attest_daa']) || !hasField(raw, ['priceE8', 'price_e8'])) return null;
  const attestDaa = readI64(raw, ['attestDaa', 'attest_daa']);
  const daa = readI64(raw, ['daa', 'blockScore', 'block_score']);
  if (attestDaa == null || daa == null) return null;
  const named = phaseOf(raw, GUESS_PHASES);
  if (named == null || named.phase > 1n) return null;
  const feeBps = guessFeeBps(raw);
  if (feeBps == null || feeBps > 5000n || !guessListedSchedule(raw)) return { accepted: false, reason: 'listed', attestDaa };
  if (named.phase !== 1n) return { accepted: false, reason: 'phase', attestDaa };
  const price = hasField(raw, ['priceE8']) ? raw.priceE8 : raw.price_e8;
  const cents = eventNearestCent(price);
  if (cents == null) return null;
  const coin = readI64(raw, ['coinSompi', 'coin_sompi']);
  if (coin == null) return null;
  if (daa < attestDaa) return { accepted: false, reason: 'early', attestDaa };
  const priceValue = readI64(raw, ['priceE8', 'price_e8']);
  if (priceValue == null) return null;
  const roundTs = optionalScore(raw, ['roundTs', 'round_ts']);
  if (!unsignedRoundWindowOk(raw, roundTs)) return { accepted: false, reason: 'window', attestDaa };
  return withRound(raw, priceValue, {
    accepted: true,
    attestDaa,
    settled: cents,
    nextCoinSompi: coin,
    nextPhase: 2n,
    inputs: 1,
    outputs: 1,
    authOutputs: 1,
  });
}

export function eventGuessAttestSentence(quote) {
  if (!quote) return '';
  if (!quote.accepted) {
    if (quote.reason === 'early') return `The price waits until block score ${quote.attestDaa}.`;
    if (quote.reason === 'phase') return 'The price waits until entries stop.';
    if (quote.reason === 'listed') return 'It is not listed, so the price cannot be attested.';
    if (quote.reason === 'round') return 'The round signature does not match.';
    if (quote.reason === 'window') return 'This round is outside the resolve window.';
    return 'The price cannot be attested.';
  }
  const kept = formatSompiKas(quote.nextCoinSompi);
  if (kept === '' || typeof quote.settled !== 'bigint') return '';
  const checked = quote.roundChecked === true ? ' The round signature matches.' : '';
  return `The attested price is ${centWord(quote.settled)}. The coin stays ${kept}.${checked}`;
}

const KEEPER_SLACK_SOMPI = 5000000n;

function linePoolSompi(raw) {
  const totalH = readI64(raw, ['totalH', 'total_h']);
  const totalB = readI64(raw, ['totalB', 'total_b']);
  if (totalH == null || totalB == null) return null;
  const pool = fitsAdd(totalH, totalB);
  if (pool == null) return null;
  return unitsToSompi(pool);
}

function keeperBounds(coin, poolSompi) {
  if (coin < poolSompi) return null;
  const dropped = coin > KEEPER_SLACK_SOMPI ? coin - KEEPER_SLACK_SOMPI : 0n;
  const min = dropped > poolSompi ? dropped : poolSompi;
  return { min, max: coin };
}

function keeperRangeSentence(quote) {
  if (!quote || typeof quote.minSompi !== 'bigint' || typeof quote.maxSompi !== 'bigint') return '';
  const low = formatSompiKas(quote.minSompi);
  const high = formatSompiKas(quote.maxSompi);
  if (!low || !high) return '';
  if (quote.minSompi === quote.maxSompi) return `The coin stays ${high}.`;
  return `The next coin stays from ${low} to ${high}.`;
}

function lineThreshold(raw) {
  if (hasField(raw, ['thresholdE8', 'threshold_e8'])) return readI64(raw, ['thresholdE8', 'threshold_e8']);
  return BigInt(PRICE_LINE_E8);
}

/** A missing resolve window stays quoted. A supplied round time must sit inside a supplied window. A supplied signature keeps the signature check. */
function unsignedRoundWindowOk(raw, roundTs) {
  if (suppliedRoundSig(raw) != null) return true;
  const resolve = optionalScore(raw, ['resolveTs', 'resolve_ts']);
  const span = optionalScore(raw, ['resolveWindow', 'resolve_window']);
  if (resolve === null || span === null || roundTs === null) return false;
  if (resolve === undefined || span === undefined || roundTs === undefined) return true;
  const end = fitsAdd(resolve, span);
  if (end == null) return false;
  return roundTs >= resolve && roundTs <= end;
}

/** When price line entries stop. This does not build a transaction. */
export function eventLineClose(raw = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || raw.shape !== 'price_line') return null;
  if (!hasField(raw, ['closeDaa', 'close_daa'])) return null;
  const closeDaa = readI64(raw, ['closeDaa', 'close_daa']);
  const daa = readI64(raw, ['daa', 'blockScore', 'block_score']);
  if (closeDaa == null || daa == null) return null;
  const named = phaseOf(raw, LINE_PHASES);
  if (named == null || named.phase !== 0n) return null;
  const coin = readI64(raw, ['coinSompi', 'coin_sompi']);
  const poolSompi = linePoolSompi(raw);
  if (coin == null || poolSompi == null) return null;
  if (daa < closeDaa) return { accepted: false, reason: 'early', closeDaa };
  const bounds = keeperBounds(coin, poolSompi);
  if (bounds == null) return { accepted: false, reason: 'coin', closeDaa };
  return {
    accepted: true,
    closeDaa,
    minSompi: bounds.min,
    maxSompi: bounds.max,
    nextPhase: 1n,
    authOutputs: 1,
  };
}

export function eventLineCloseSentence(quote) {
  if (!quote) return '';
  if (!quote.accepted) {
    if (quote.reason === 'early') return `Entries stay open until block score ${quote.closeDaa}.`;
    if (quote.reason === 'coin') return 'The coin value is below the recorded totals.';
    return 'Entries cannot stop.';
  }
  const range = keeperRangeSentence(quote);
  if (!range) return '';
  return `Entries stop at block score ${quote.closeDaa}. ${range}`;
}

/** Which side a supplied price records. This does not build a transaction. */
export function eventLinePropose(raw = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || raw.shape !== 'price_line') return null;
  if (!hasField(raw, ['priceE8', 'price_e8']) || !hasField(raw, ['roundTs', 'round_ts'])) return null;
  const price = readI64(raw, ['priceE8', 'price_e8']);
  const roundTs = readI64(raw, ['roundTs', 'round_ts']);
  if (price == null || roundTs == null) return null;
  const named = phaseOf(raw, LINE_PHASES);
  if (named == null || named.phase > 2n) return null;
  const threshold = lineThreshold(raw);
  if (threshold == null) return null;
  if (named.phase === 2n) {
    if (!hasField(raw, ['propTs', 'prop_ts'])) return null;
    const propTs = readI64(raw, ['propTs', 'prop_ts']);
    if (propTs == null) return null;
    const earlierRound = koracleRoundOk(raw, price);
    if (earlierRound.checked && !earlierRound.ok) return { accepted: false, reason: 'round' };
    if (!unsignedRoundWindowOk(raw, roundTs)) return { accepted: false, reason: 'window', roundTs };
    if (roundTs >= propTs) return { accepted: false, reason: 'later', roundTs };
  } else if (!unsignedRoundWindowOk(raw, roundTs)) {
    return { accepted: false, reason: 'window', roundTs };
  }
  const coin = readI64(raw, ['coinSompi', 'coin_sompi']);
  const poolSompi = linePoolSompi(raw);
  if (coin == null || poolSompi == null) return null;
  const bounds = keeperBounds(coin, poolSompi);
  if (bounds == null) return { accepted: false, reason: 'coin' };
  return withRound(raw, price, {
    accepted: true,
    side: price >= threshold ? 0n : 1n,
    thresholdE8: threshold,
    previousPhase: named.phase,
    roundTs,
    minSompi: bounds.min,
    maxSompi: bounds.max,
    nextPhase: 2n,
    authOutputs: 1,
  });
}

export function eventLineProposeSentence(quote) {
  if (!quote) return '';
  if (!quote.accepted) {
    if (quote.reason === 'later') return 'A later proposal must use an earlier round time.';
    if (quote.reason === 'coin') return 'The coin value is below the recorded totals.';
    if (quote.reason === 'round') return 'The round signature does not match.';
    if (quote.reason === 'window') return 'This round is outside the resolve window.';
    return 'This proposal is refused.';
  }
  const mark = formatUsdFromE8(quote.thresholdE8);
  const range = keeperRangeSentence(quote);
  if (!mark || !range) return '';
  const where = quote.side === 0n
    ? `at or above ${mark}, so the higher side is recorded`
    : `below ${mark}, so the lower side is recorded`;
  const replace = quote.previousPhase === 2n ? ' This earlier round replaces the recorded side.' : '';
  const stop = quote.previousPhase === 0n ? ' Entries stop with this proposal.' : '';
  const checked = quote.roundChecked === true ? ' The round signature matches.' : '';
  return `This price is ${where}.${replace}${stop} ${range}${checked}`;
}

function linePropSide(raw) {
  if (!hasField(raw, ['propSide', 'prop_side'])) return undefined;
  const side = readI64(raw, ['propSide', 'prop_side'], -1n);
  if (side !== 0n && side !== 1n) return undefined;
  return side;
}

function lineKeeperQuote(raw, scoreName, score) {
  const coin = readI64(raw, ['coinSompi', 'coin_sompi']);
  const poolSompi = linePoolSompi(raw);
  if (coin == null || poolSompi == null) return null;
  const bounds = keeperBounds(coin, poolSompi);
  if (bounds == null) return { accepted: false, reason: 'coin', [scoreName]: score };
  return {
    accepted: true,
    [scoreName]: score,
    minSompi: bounds.min,
    maxSompi: bounds.max,
    authOutputs: 1,
  };
}

/** When a recorded price line side becomes final. This does not build a transaction. */
export function eventLineFinal(raw = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || raw.shape !== 'price_line') return null;
  if (!hasField(raw, ['finalizeDaa', 'finalize_daa'])) return null;
  const finalizeDaa = readI64(raw, ['finalizeDaa', 'finalize_daa']);
  const daa = readI64(raw, ['daa', 'blockScore', 'block_score']);
  if (finalizeDaa == null || daa == null) return null;
  const named = phaseOf(raw, LINE_PHASES);
  if (named == null || named.phase > 2n) return null;
  if (named.phase !== 2n) return { accepted: false, reason: 'phase', finalizeDaa };
  if (daa < finalizeDaa) return { accepted: false, reason: 'early', finalizeDaa };
  const quote = lineKeeperQuote(raw, 'finalizeDaa', finalizeDaa);
  if (quote == null || quote.accepted === false) return quote;
  const propSide = linePropSide(raw);
  return { ...quote, nextPhase: 3n, ...(propSide === undefined ? {} : { propSide }) };
}

export function eventLineFinalSentence(quote) {
  if (!quote) return '';
  if (!quote.accepted) {
    if (quote.reason === 'early') return `The recorded side waits until block score ${quote.finalizeDaa}.`;
    if (quote.reason === 'phase') return 'The result waits until a side is recorded.';
    if (quote.reason === 'coin') return 'The coin value is below the recorded totals.';
    return 'The result cannot become final.';
  }
  const range = keeperRangeSentence(quote);
  if (!range) return '';
  const side = quote.propSide === 0n ? 'The higher side' : quote.propSide === 1n ? 'The lower side' : 'The recorded side';
  return `${side} becomes final at block score ${quote.finalizeDaa}. ${range}`;
}

/** When an open or closed price line moves to refund. This does not build a transaction. */
export function eventLineRefund(raw = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || raw.shape !== 'price_line') return null;
  if (!hasField(raw, ['refundDaa', 'refund_daa'])) return null;
  const refundDaa = readI64(raw, ['refundDaa', 'refund_daa']);
  const daa = readI64(raw, ['daa', 'blockScore', 'block_score']);
  if (refundDaa == null || daa == null) return null;
  const named = phaseOf(raw, LINE_PHASES);
  if (named == null || named.phase > 1n) return null;
  if (daa < refundDaa) return { accepted: false, reason: 'early', refundDaa };
  const quote = lineKeeperQuote(raw, 'refundDaa', refundDaa);
  if (quote == null || quote.accepted === false) return quote;
  return { ...quote, nextPhase: 4n };
}

export function eventLineRefundSentence(quote) {
  if (!quote) return '';
  if (!quote.accepted) {
    if (quote.reason === 'early') return `A refund waits until block score ${quote.refundDaa}.`;
    if (quote.reason === 'coin') return 'The coin value is below the recorded totals.';
    return 'A refund cannot open.';
  }
  const range = keeperRangeSentence(quote);
  if (!range) return '';
  return `A refund opens at block score ${quote.refundDaa}. ${range}`;
}


function payProgress(raw) {
  if (!hasField(raw, ['nH', 'n_h']) || !hasField(raw, ['nB', 'n_b']) || !hasField(raw, ['claimed'])) return undefined;
  const nH = readI64(raw, ['nH', 'n_h']);
  const nB = readI64(raw, ['nB', 'n_b']);
  const claimed = readI64(raw, ['claimed']);
  if (nH == null || nB == null || claimed == null) return null;
  const count = fitsAdd(nH, nB);
  const next = fitsAdd(claimed, 1n);
  if (count == null || next == null) return null;
  if (next > count) return { over: true };
  return { last: next === count };
}

function payOwnerFloor(sum) {
  if (sum == null || sum < 0n) return null;
  return sum > KEEPER_SLACK_SOMPI ? sum - KEEPER_SLACK_SOMPI : 0n;
}

/** What a price line coin holds after one receipt is paid. This does not build a transaction. */
export function eventLinePayCoin(raw = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || raw.shape !== 'price_line') return null;
  if (!hasField(raw, ['coinSompi', 'coin_sompi']) || !hasField(raw, ['receiptSompi', 'receipt_sompi'])) return null;
  const quote = eventPayQuote(raw);
  if (quote == null || quote.shape !== 'price_line') return null;
  const progress = payProgress(raw);
  if (progress == null) return null;
  const coin = readI64(raw, ['coinSompi', 'coin_sompi']);
  const receipt = readI64(raw, ['receiptSompi', 'receipt_sompi']);
  if (coin == null || receipt == null) return null;
  if (progress.over) return { accepted: false, reason: 'count' };
  const owed = quote.owedSompi;
  if (typeof owed !== 'bigint') return null;
  if (progress.last && quote.feeUnits === 0n) {
    const floor = payOwnerFloor(fitsAdd(coin, receipt));
    if (floor == null) return null;
    return {
      accepted: true,
      ends: true,
      owedSompi: owed,
      ownerMinSompi: floor,
      authOutputs: 0,
      feeUnits: quote.feeUnits,
    };
  }
  if (coin < owed) return { accepted: false, reason: 'coin' };
  const next = coin - owed;
  let feeSompi = 0n;
  if (progress.last && quote.feeUnits > 0n) {
    feeSompi = unitsToSompi(quote.feeUnits);
    if (feeSompi == null) return null;
    if (next < feeSompi) return { accepted: false, reason: 'fee' };
  }
  const floor = payOwnerFloor(fitsAdd(owed, receipt));
  if (floor == null) return null;
  return {
    accepted: true,
    ends: false,
    nextCoinSompi: next,
    owedSompi: owed,
    ownerMinSompi: floor,
    authOutputs: 1,
    feeUnits: quote.feeUnits,
    feeSompi,
  };
}

export function eventLinePayCoinSentence(quote) {
  if (!quote) return '';
  if (!quote.accepted) {
    if (quote.reason === 'count') return 'This pay is past the recorded receipt count.';
    if (quote.reason === 'coin') return 'The coin does not cover this pay.';
    if (quote.reason === 'fee') return 'The next coin would sit below the fee.';
    return 'This pay cannot move the coin.';
  }
  const owner = formatSompiKas(quote.ownerMinSompi);
  if (!owner) return '';
  if (quote.ends) return `The coin ends. The receipt owner output is at least ${owner}.`;
  const next = formatSompiKas(quote.nextCoinSompi);
  if (!next) return '';
  if (quote.feeSompi > 0n) {
    const fee = formatUnitsKas(quote.feeUnits);
    if (!fee) return '';
    return `The next coin holds ${next} and keeps at least the ${fee} fee. The receipt owner output is at least ${owner}.`;
  }
  return `The next coin holds ${next}. The receipt owner output is at least ${owner}.`;
}


function suppliedReceipt(raw) {
  return hasField(raw, ['receiptSompi', 'receipt_sompi'])
    || hasField(raw, ['receiptAmount', 'receipt_amount'])
    || hasField(raw, ['receiptSide', 'receipt_side']);
}

/** When a supplied receipt can move with the event coin. This does not build a transaction. */
export function eventReceiptMove(raw = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  if (raw.shape !== 'price_line' && raw.shape !== 'price_guess') return null;
  if (!suppliedReceipt(raw)) return null;
  const named = phaseOf(raw, raw.shape === 'price_line' ? LINE_PHASES : GUESS_PHASES);
  if (named == null) return null;
  const open = raw.shape === 'price_line'
    ? named.phase === 3n || named.phase === 4n
    : named.phase === 2n || named.phase === 3n;
  if (!open) return { accepted: false, reason: 'phase', shape: raw.shape, phase: named.phase };
  return { accepted: true, shape: raw.shape, phase: named.phase, authOutputs: 0 };
}

export function eventReceiptMoveSentence(quote) {
  if (!quote) return '';
  if (!quote.accepted) {
    if (quote.reason === 'phase' && quote.shape === 'price_line') {
      return 'This receipt waits until the result is final or a refund is open.';
    }
    if (quote.reason === 'phase' && quote.shape === 'price_guess') {
      return 'This receipt waits until the price is attested.';
    }
    return 'This receipt cannot move.';
  }
  return 'This receipt is the second input and creates no covenant output.';
}


/** Names the two coins a tic tac toe join would spend. The second coin is required. No other input is accepted. Version 1 because the next coin is bound. This does not submit. */
export function eventMatchJoinInputs(raw = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || raw.shape !== 'tictactoe') return null;
  const stateRaw = firstPresent(raw, ['stateOutpoint', 'state_outpoint']);
  const joinerRaw = firstPresent(raw, ['joinerOutpoint', 'joiner_outpoint']);
  if (stateRaw === undefined && joinerRaw === undefined) return null;
  if (hasField(raw, ['signature', 'sig', 'witness'])) return refusedInputs('signed');
  if (stateRaw === undefined) return refusedInputs('state');
  if (joinerRaw === undefined) return refusedInputs('joiner');
  const state = readOutpoint(stateRaw);
  const joinerCoin = readOutpoint(joinerRaw);
  if (state == null || joinerCoin == null) return null;
  if (`${state.txid}:${state.index}` === `${joinerCoin.txid}:${joinerCoin.index}`) return refusedInputs('duplicate');
  const join = eventMatchJoin(raw);
  if (join == null) return null;
  if (!join.accepted) return join;
  const one = unitsToSompi(join.amountUnits);
  if (one == null) return null;
  if (state.valueSompi !== one) return refusedInputs('coin');
  if (joinerCoin.valueSompi !== one) return refusedInputs('match');
  return {
    accepted: true,
    version: 1,
    submit: false,
    covenantBound: true,
    inputs: [
      {
        index: 0,
        role: 'state',
        txid: state.txid,
        outpointIndex: state.index,
        valueSompi: state.valueSompi,
        covenant: true,
      },
      {
        index: 1,
        role: 'joiner',
        txid: joinerCoin.txid,
        outpointIndex: joinerCoin.index,
        valueSompi: joinerCoin.valueSompi,
        covenant: false,
      },
    ],
    outputs: [{ index: 0, role: 'state', valueSompi: join.nextCoinSompi, covenant: true }],
  };
}

export function eventMatchJoinInputsSentence(plan) {
  if (!plan) return '';
  if (!plan.accepted) {
    if (plan.reason === 'signed') return 'This plan refuses a signature. This page does not send KAS.';
    if (plan.reason === 'state') return 'The waiting coin is not on this page. This page does not send KAS.';
    if (plan.reason === 'joiner') return 'The second coin is not on this page. This page does not send KAS.';
    if (plan.reason === 'duplicate') return 'The same coin is used twice. This page does not send KAS.';
    if (plan.reason === 'match') return 'The second coin must match the amount. This page does not send KAS.';
    if (plan.reason === 'coin') return 'The waiting coin must equal the amount. This page does not send KAS.';
    return '';
  }
  const one = formatSompiKas(plan.inputs[0].valueSompi);
  const pool = formatSompiKas(plan.outputs[0].valueSompi);
  if (!one || !pool) return '';
  return `Input 0 is the waiting coin of ${one}. Input 1 matches that amount. No other input is accepted. Output 0 is the live coin of ${pool}. This page does not send KAS.`;
}


function receiptOwnerWindow(receiptSompi) {
  if (receiptSompi < KEEPER_SLACK_SOMPI) return null;
  return { min: receiptSompi - KEEPER_SLACK_SOMPI, max: receiptSompi };
}

function receiptPairEntry(raw) {
  if (raw.shape === 'price_line') {
    const pay = eventLinePayCoin(raw);
    if (pay == null || pay.accepted !== true) return null;
    const coin = readI64(raw, ['coinSompi', 'coin_sompi']);
    const receipt = readI64(raw, ['receiptSompi', 'receipt_sompi']);
    if (coin == null || receipt == null) return null;
    if (pay.ends) {
      return {
        accepted: true,
        kind: 'pay',
        coinSompi: coin,
        receiptSompi: receipt,
        authOutputs: 0,
        outputs: [{ index: 0, role: 'owner', minSompi: pay.ownerMinSompi, covenant: false }],
      };
    }
    return {
      accepted: true,
      kind: 'pay',
      coinSompi: coin,
      receiptSompi: receipt,
      authOutputs: 1,
      outputs: [
        { index: 0, role: 'state', valueSompi: pay.nextCoinSompi, covenant: true },
        { index: 1, role: 'owner', minSompi: pay.ownerMinSompi, covenant: false },
      ],
    };
  }
  const named = phaseOf(raw, GUESS_PHASES);
  if (named == null) return null;
  if (named.phase === 3n && releaseAsked(raw)) {
    const released = eventGuessRelease(raw);
    if (released == null || released.accepted !== true) return null;
    const window = receiptOwnerWindow(released.receiptSompi);
    if (window == null) return null;
    return {
      accepted: true,
      kind: 'release',
      coinSompi: released.nextCoinSompi,
      receiptSompi: released.receiptSompi,
      authOutputs: 1,
      outputs: [
        { index: 0, role: 'state', valueSompi: released.nextCoinSompi, covenant: true },
        { index: 1, role: 'owner', minSompi: window.min, maxSompi: window.max, covenant: false },
      ],
    };
  }
  if (named.phase !== 2n) return null;
  // Check the listed scores before the closer, so a bad score still says the coins cannot move.
  if (!guessListedSchedule(raw)) return refusedInputs('listed');
  if (!suppliedFeeWithinCap(raw)) return refusedInputs('listed');
  const amount = suppliedMoveAmount(raw);
  if (amount === null) return refusedInputs('amount');
  if (amount !== undefined && amount < DEPOSIT_MIN_UNITS) return refusedInputs('small');
  const receiptCoin = optionalScore(raw, ['receiptSompi', 'receipt_sompi']);
  if (receiptCoin === null) return null;
  if (receiptCoin !== undefined && receiptCoin !== DEPOSIT_RECEIPT_SOMPI) return refusedInputs('value');
  const poolMatch = suppliedPoolMatch(raw);
  if (poolMatch === false) return refusedInputs('outpoint');
  if (poolMatch !== true) return null;
  const closer = eventGuessCloser(raw);
  if (closer == null || closer.replaces !== true) return null;
  const pool = readI64(raw, ['pool', 'poolUnits', 'pool_units']);
  const coin = readI64(raw, ['coinSompi', 'coin_sompi']);
  const receipt = readI64(raw, ['receiptSompi', 'receipt_sompi']);
  if (pool == null || coin == null || receipt == null) return null;
  const feeBps = guessFeeBps(raw);
  if (feeBps == null || feeBps > 5000n || !guessListedSchedule(raw)) return refusedInputs('listed');
  if (receipt !== DEPOSIT_RECEIPT_SOMPI) return refusedInputs('value');
  const poolSompi = unitsToSompi(pool);
  if (poolSompi == null) return null;
  if (coin !== poolSompi) return refusedInputs('outpoint');
  const window = receiptOwnerWindow(receipt);
  if (window == null) return null;
  return {
    accepted: true,
    kind: 'improve',
    coinSompi: coin,
    receiptSompi: receipt,
    authOutputs: 1,
    outputs: [
      { index: 0, role: 'state', valueSompi: coin, covenant: true },
      { index: 1, role: 'owner', minSompi: window.min, maxSompi: window.max, covenant: false },
    ],
  };
}

/** Names the state coin and the receipt coin. Those are the two inputs of this covenant. A plain input beside them is allowed. Version 1 when the next coin is bound. This does not submit. */
export function eventReceiptInputs(raw = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  if (raw.shape !== 'price_line' && raw.shape !== 'price_guess') return null;
  const stateRaw = firstPresent(raw, ['stateOutpoint', 'state_outpoint']);
  const receiptRaw = firstPresent(raw, ['receiptOutpoint', 'receipt_outpoint']);
  if (stateRaw === undefined && receiptRaw === undefined) return null;
  if (hasField(raw, ['signature', 'sig', 'witness'])) return refusedInputs('signed');
  if (stateRaw === undefined) return refusedInputs('state');
  if (receiptRaw === undefined) return refusedInputs('receipt');
  const state = readOutpoint(stateRaw);
  const receiptCoin = readOutpoint(receiptRaw);
  if (state == null || receiptCoin == null) return null;
  if (`${state.txid}:${state.index}` === `${receiptCoin.txid}:${receiptCoin.index}`) return refusedInputs('duplicate');
  const entry = receiptPairEntry(raw);
  if (entry == null) return null;
  if (!entry.accepted) return entry;
  if (state.valueSompi !== entry.coinSompi) return refusedInputs('outpoint');
  if (receiptCoin.valueSompi !== entry.receiptSompi) return refusedInputs('value');
  return {
    accepted: true,
    version: 1,
    submit: false,
    covenantBound: entry.authOutputs > 0,
    kind: entry.kind,
    authOutputs: entry.authOutputs,
    inputs: [
      {
        index: 0,
        role: 'state',
        txid: state.txid,
        outpointIndex: state.index,
        valueSompi: state.valueSompi,
        covenant: true,
      },
      {
        index: 1,
        role: 'receipt',
        txid: receiptCoin.txid,
        outpointIndex: receiptCoin.index,
        valueSompi: receiptCoin.valueSompi,
        covenant: true,
      },
    ],
    outputs: entry.outputs,
  };
}

export function eventReceiptInputsSentence(plan) {
  if (!plan) return '';
  if (!plan.accepted) {
    if (plan.reason === 'signed') return 'This plan refuses a signature. This page does not send KAS.';
    if (plan.reason === 'state') return 'The state coin is not on this page. This page does not send KAS.';
    if (plan.reason === 'receipt') return 'The receipt coin is not on this page. This page does not send KAS.';
    if (plan.reason === 'duplicate') return 'The same coin is used twice. This page does not send KAS.';
    if (plan.reason === 'outpoint') return 'The state coin value does not match this coin. This page does not send KAS.';
    if (plan.reason === 'value') return 'The receipt coin value does not match this receipt. This page does not send KAS.';
    if (plan.reason === 'listed') return 'It is not listed, so these coins cannot move. This page does not send KAS.';
    if (plan.reason === 'small') return 'The receipt amount is below 1 KAS, so these coins cannot move. This page does not send KAS.';
    if (plan.reason === 'amount') return 'The receipt amount is not a whole number of units, so these coins cannot move. This page does not send KAS.';
    return '';
  }
  const state = formatSompiKas(plan.inputs[0].valueSompi);
  const receipt = formatSompiKas(plan.inputs[1].valueSompi);
  if (!state || !receipt) return '';
  const pair = 'It is two inputs of this covenant. A plain input beside them is allowed.';
  const head = plan.kind === 'release'
    ? `Input 0 is the fee coin of ${state}. Input 1 is the receipt coin of ${receipt}. ${pair}`
    : `Input 0 is the state coin of ${state}. Input 1 is the receipt coin of ${receipt}. ${pair}`;
  const successor = plan.outputs.find((row) => row.role === 'state');
  const owner = plan.outputs.find((row) => row.role === 'owner');
  let mid = '';
  if (successor && typeof successor.valueSompi === 'bigint') {
    const stayed = successor.valueSompi === plan.inputs[0].valueSompi;
    const label = formatSompiKas(successor.valueSompi);
    if (!label) return '';
    mid = stayed ? ` Output 0 stays ${label}.` : ` Output 0 is the next coin of ${label}.`;
  } else if (plan.authOutputs === 0) {
    mid = ' The coin ends.';
  }
  let tail = '';
  if (owner && typeof owner.minSompi === 'bigint') {
    const low = formatSompiKas(owner.minSompi);
    if (!low) return '';
    if (typeof owner.maxSompi === 'bigint') {
      const high = formatSompiKas(owner.maxSompi);
      if (!high) return '';
      tail = ` The receipt owner output stays from ${low} to ${high}.`;
    } else {
      tail = ` The receipt owner output is at least ${low}.`;
    }
  }
  return `${head}${mid}${tail} This page does not send KAS.`;
}


function openerWindow(sompi) {
  if (sompi == null || sompi < 0n) return null;
  const min = sompi > KEEPER_SLACK_SOMPI ? sompi - KEEPER_SLACK_SOMPI : 0n;
  return { min, max: sompi };
}

function matchStateAction(raw) {
  const cancel = eventMatchCancel(raw);
  if (cancel && cancel.accepted === true) {
    return { kind: 'cancel', coinSompi: cancel.returnSompi, bound: false };
  }
  const refund = eventMatchRefund(raw);
  if (refund && refund.accepted === true) {
    return { kind: 'refund', coinSompi: refund.returnSompi, bound: false };
  }
  const move = eventMatchMove(raw);
  if (move && move.accepted === true) return { kind: 'move', bound: true };
  const resign = eventMatchResign(raw);
  if (resign && resign.accepted === true) return { kind: 'resign', bound: true };
  const timeout = eventMatchTimeout(raw);
  if (timeout && timeout.accepted === true) return { kind: 'timeout', bound: true };
  return null;
}

/** Names the one coin a tic tac toe move, resign, timeout, cancel, or refund spends. No other input is accepted. Version 1 when the next coin is bound. This does not submit. */
export function eventMatchStateInputs(raw = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || raw.shape !== 'tictactoe') return null;
  const stateRaw = firstPresent(raw, ['stateOutpoint', 'state_outpoint']);
  if (stateRaw === undefined) return null;
  if (hasField(raw, ['signature', 'sig', 'witness'])) return refusedInputs('signed');
  const state = readOutpoint(stateRaw);
  if (state == null) return null;
  const action = matchStateAction(raw);
  if (action == null) return null;
  let coinSompi = action.coinSompi;
  if (action.bound) {
    coinSompi = readI64(raw, ['coinSompi', 'coin_sompi']);
    if (coinSompi == null) return null;
  }
  if (state.valueSompi !== coinSompi) return refusedInputs('outpoint');
  const window = action.bound ? null : openerWindow(coinSompi);
  if (!action.bound && window == null) return null;
  return {
    accepted: true,
    version: 1,
    submit: false,
    covenantBound: action.bound,
    kind: action.kind,
    authOutputs: action.bound ? 1 : 0,
    inputs: [{
      index: 0,
      role: 'state',
      txid: state.txid,
      outpointIndex: state.index,
      valueSompi: state.valueSompi,
      covenant: true,
    }],
    outputs: action.bound
      ? [{ index: 0, role: 'state', valueSompi: coinSompi, covenant: true }]
      : [{ index: 0, role: 'opener', minSompi: window.min, maxSompi: window.max, covenant: false }],
  };
}

export function eventMatchStateInputsSentence(plan) {
  if (!plan) return '';
  if (!plan.accepted) {
    if (plan.reason === 'signed') return 'This plan refuses a signature. This page does not send KAS.';
    if (plan.reason === 'outpoint') return 'The state coin value does not match this coin. This page does not send KAS.';
    return '';
  }
  const coin = formatSompiKas(plan.inputs[0].valueSompi);
  if (!coin) return '';
  if (!plan.covenantBound) {
    const owner = plan.outputs[0];
    const low = formatSompiKas(owner.minSompi);
    const high = formatSompiKas(owner.maxSompi);
    if (!low || !high) return '';
    return `Input 0 is the waiting coin of ${high}. No other input is accepted. The opener output stays from ${low} to ${high}. This page does not send KAS.`;
  }
  const stayed = formatSompiKas(plan.outputs[0].valueSompi);
  if (!stayed) return '';
  return `Input 0 is the live coin of ${coin}. No other input is accepted. Output 0 stays ${stayed}. This page does not send KAS.`;
}

function readyStateCoin(raw, shapes) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || !shapes.includes(raw.shape)) return null;
  const stateRaw = firstPresent(raw, ['stateOutpoint', 'state_outpoint']);
  if (stateRaw === undefined) return null;
  return readOutpoint(stateRaw);
}

function stateInputRow(state) {
  return {
    index: 0,
    role: 'state',
    txid: state.txid,
    outpointIndex: state.index,
    valueSompi: state.valueSompi,
    covenant: true,
  };
}

function oneCoinBase(state, extra) {
  return {
    accepted: true,
    version: 1,
    submit: false,
    inputs: [stateInputRow(state)],
    ...extra,
  };
}

function refusedCoinSentence(plan) {
  if (!plan || plan.accepted) return '';
  if (plan.reason === 'signed') return 'This plan refuses a signature. This page does not send KAS.';
  if (plan.reason === 'outpoint') return 'The state coin value does not match this coin. This page does not send KAS.';
  return '';
}

/** Names the live coin a finished tic tac toe pays. That coin is input 0 and the one input of this covenant. A plain input beside it is allowed. Version 1 when the fee coin stays bound. This does not submit. */
export function eventMatchClaimInputs(raw = {}) {
  const state = readyStateCoin(raw, ['tictactoe']);
  if (state == null) return null;
  const claim = eventMatchClaim(raw);
  if (claim == null || claim.accepted !== true) return null;
  if (hasField(raw, ['signature', 'sig', 'witness'])) return refusedInputs('signed');
  if (claim.winner === 3n) {
    const units = fitsAdd(claim.eachUnits, claim.eachUnits);
    const poolSompi = units == null ? null : unitsToSompi(units);
    const one = unitsToSompi(claim.eachUnits);
    const window = poolSompi == null ? null : openerWindow(poolSompi);
    if (poolSompi == null || one == null || window == null) return null;
    if (state.valueSompi !== poolSompi) return refusedInputs('outpoint');
    return oneCoinBase(state, {
      covenantBound: false,
      kind: 'draw',
      authOutputs: 0,
      outputs: [
        { index: 0, role: 'return', maxSompi: one, covenant: false },
        { index: 1, role: 'return', maxSompi: one, covenant: false },
      ],
      togetherMin: window.min,
      togetherMax: window.max,
    });
  }
  const poolSompi = claim.paySompi + claim.feeSompi;
  const window = openerWindow(claim.paySompi);
  if (window == null) return null;
  if (state.valueSompi !== poolSompi) return refusedInputs('outpoint');
  if (claim.takesFee) {
    return oneCoinBase(state, {
      covenantBound: true,
      kind: 'win',
      authOutputs: 1,
      outputs: [
        { index: 0, role: 'state', valueSompi: claim.feeSompi, covenant: true },
        { index: 1, role: 'winner', minSompi: window.min, maxSompi: window.max, covenant: false },
      ],
    });
  }
  return oneCoinBase(state, {
    covenantBound: false,
    kind: 'win',
    authOutputs: 0,
    outputs: [
      { index: 0, role: 'winner', minSompi: window.min, maxSompi: window.max, covenant: false },
    ],
  });
}

export function eventMatchClaimInputsSentence(plan) {
  if (!plan) return '';
  if (!plan.accepted) return refusedCoinSentence(plan);
  const coin = formatSompiKas(plan.inputs[0].valueSompi);
  if (!coin) return '';
  if (plan.kind === 'draw') {
    const each = formatSompiKas(plan.outputs[0].maxSompi);
    const low = formatSompiKas(plan.togetherMin);
    const high = formatSompiKas(plan.togetherMax);
    if (!each || !low || !high) return '';
    return `Input 0 is the live coin of ${coin}. It is the one input of this covenant. A plain input beside it is allowed. Each return is at most ${each}. Together they stay from ${low} to ${high}. This page does not send KAS.`;
  }
  const winner = plan.outputs[plan.outputs.length - 1];
  const low = formatSompiKas(winner.minSompi);
  const high = formatSompiKas(winner.maxSompi);
  if (!low || !high) return '';
  if (plan.covenantBound) {
    const fee = formatSompiKas(plan.outputs[0].valueSompi);
    if (fee === '') return '';
    return `Input 0 is the live coin of ${coin}. It is the one input of this covenant. A plain input beside it is allowed. Output 0 is the fee coin of ${fee}. The winner output stays from ${low} to ${high}. This page does not send KAS.`;
  }
  return `Input 0 is the live coin of ${coin}. It is the one input of this covenant. A plain input beside it is allowed. The winner output stays from ${low} to ${high}. This page does not send KAS.`;
}

function guessKeepEntry(quote, kind) {
  return {
    kind,
    coinSompi: quote.nextCoinSompi,
    covenantBound: true,
    authOutputs: 1,
    outputs: [{ index: 0, role: 'state', valueSompi: quote.nextCoinSompi, covenant: true }],
  };
}

/** Names the state coin a nearest cent seal, attestation, or pay entry spends. That coin is input 0 and the one input of this covenant. A plain input beside it is allowed. This does not submit. */
export function eventGuessOneInputs(raw = {}) {
  const state = readyStateCoin(raw, ['price_guess']);
  if (state == null) return null;
  const seal = eventGuessSeal(raw);
  const attest = eventGuessAttest(raw);
  const fin = eventGuessFinalize(raw);
  let entry = null;
  if (seal && seal.accepted === true) entry = guessKeepEntry(seal, 'seal');
  else if (attest && attest.accepted === true) entry = guessKeepEntry(attest, 'attest');
  else if (fin && fin.accepted === true) {
    const window = openerWindow(fin.paySompi);
    if (window == null) return null;
    entry = {
      kind: 'finalize',
      coinSompi: fin.paySompi + fin.feeSompi,
      covenantBound: true,
      authOutputs: 1,
      outputs: [
        { index: 0, role: 'state', valueSompi: fin.feeSompi, covenant: true },
        { index: 1, role: 'owner', minSompi: window.min, maxSompi: window.max, covenant: false },
      ],
    };
  }
  if (entry == null) return null;
  if (hasField(raw, ['signature', 'sig', 'witness'])) return refusedInputs('signed');
  if (state.valueSompi !== entry.coinSompi) return refusedInputs('outpoint');
  return oneCoinBase(state, {
    covenantBound: entry.covenantBound,
    kind: entry.kind,
    authOutputs: entry.authOutputs,
    outputs: entry.outputs,
  });
}

export function eventGuessOneInputsSentence(plan) {
  if (!plan) return '';
  if (!plan.accepted) return refusedCoinSentence(plan);
  const coin = formatSompiKas(plan.inputs[0].valueSompi);
  if (!coin) return '';
  if (plan.kind === 'seal' || plan.kind === 'attest') {
    const stayed = formatSompiKas(plan.outputs[0].valueSompi);
    if (stayed === '') return '';
    return `Input 0 is the state coin of ${coin}. It is the one input of this covenant. A plain input beside it is allowed. Output 0 stays ${stayed}. This page does not send KAS.`;
  }
  const fee = formatSompiKas(plan.outputs[0].valueSompi);
  const low = formatSompiKas(plan.outputs[1].minSompi);
  const high = formatSompiKas(plan.outputs[1].maxSompi);
  if (fee === '' || !low || !high) return '';
  return `Input 0 is the state coin of ${coin}. It is the one input of this covenant. A plain input beside it is allowed. Output 0 is the fee coin of ${fee}. The recorded guess output stays from ${low} to ${high}. This page does not send KAS.`;
}

function lineClockEntry(raw) {
  const close = eventLineClose(raw);
  if (close && close.accepted === true) return { kind: 'close', quote: close };
  const propose = eventLinePropose(raw);
  if (propose && propose.accepted === true) return { kind: 'propose', quote: propose };
  const finalQuote = eventLineFinal(raw);
  if (finalQuote && finalQuote.accepted === true) return { kind: 'final', quote: finalQuote };
  const refund = eventLineRefund(raw);
  if (refund && refund.accepted === true) return { kind: 'refund', quote: refund };
  return null;
}

/** Names the state coin a price line clock entry keeps. That coin is input 0 and the one input of this covenant. A plain input beside it is allowed. This does not submit. */
export function eventLineClockInputs(raw = {}) {
  const state = readyStateCoin(raw, ['price_line']);
  if (state == null) return null;
  const entry = lineClockEntry(raw);
  if (entry == null) return null;
  const quote = entry.quote;
  if (typeof quote.minSompi !== 'bigint' || typeof quote.maxSompi !== 'bigint') return null;
  if (hasField(raw, ['signature', 'sig', 'witness'])) return refusedInputs('signed');
  if (state.valueSompi !== quote.maxSompi) return refusedInputs('outpoint');
  return oneCoinBase(state, {
    covenantBound: true,
    kind: entry.kind,
    authOutputs: 1,
    outputs: [{
      index: 0,
      role: 'state',
      minSompi: quote.minSompi,
      maxSompi: quote.maxSompi,
      covenant: true,
    }],
  });
}

export function eventLineClockInputsSentence(plan) {
  if (!plan) return '';
  if (!plan.accepted) return refusedCoinSentence(plan);
  const coin = formatSompiKas(plan.inputs[0].valueSompi);
  const range = keeperRangeSentence({
    minSompi: plan.outputs[0].minSompi,
    maxSompi: plan.outputs[0].maxSompi,
  });
  if (!coin || !range) return '';
  return `Input 0 is the state coin of ${coin}. It is the one input of this covenant. A plain input beside it is allowed. ${range} This page does not send KAS.`;
}

function ownerFloorEntry(raw) {
  if (raw.shape === 'price_line') {
    const coin = readI64(raw, ['coinSompi', 'coin_sompi']);
    if (coin == null || coin <= 1n) return null;
    const split = ownerClaimSompi(coin);
    if (split == null || split.leave <= 0n || split.claim <= 0n || split.leave >= coin) return null;
    return {
      kind: 'price',
      coinSompi: coin,
      leaveSompi: split.leave,
      claimSompi: split.claim,
    };
  }
  if (raw.shape === 'price_guess') {
    const claim = eventGuessFeeClaim(raw);
    if (claim == null || claim.accepted !== true) return null;
    return {
      kind: 'guess',
      coinSompi: claim.coinSompi,
      leaveSompi: claim.leaveSompi,
      claimSompi: claim.claimSompi,
    };
  }
  if (raw.shape === 'tictactoe') {
    const claim = eventMatchFeeClaim(raw);
    if (claim == null || claim.accepted !== true) return null;
    return {
      kind: 'tic',
      coinSompi: claim.coinSompi,
      leaveSompi: claim.leaveSompi,
      claimSompi: claim.claimSompi,
    };
  }
  return null;
}

/** Names the coin an owner claim keeps. No other input is accepted. The owner output has no required minimum. This does not submit. */
export function eventOwnerCoins(raw = {}) {
  const state = readyStateCoin(raw, ['price_line', 'price_guess', 'tictactoe']);
  if (state == null) return null;
  const entry = ownerFloorEntry(raw);
  if (entry == null) return null;
  if (hasField(raw, ['signature', 'sig', 'witness'])) return refusedInputs('signed');
  if (state.valueSompi !== entry.coinSompi) return refusedInputs('outpoint');
  return oneCoinBase(state, {
    covenantBound: true,
    kind: entry.kind,
    authOutputs: 1,
    outputs: [
      { index: 0, role: 'state', minSompi: entry.leaveSompi, maxSompi: entry.coinSompi - 1n, covenant: true },
      { index: 1, role: 'owner', maxSompi: entry.claimSompi, covenant: false },
    ],
  });
}

export function eventOwnerCoinsSentence(plan) {
  if (!plan) return '';
  if (!plan.accepted) return refusedCoinSentence(plan);
  const coin = formatSompiKas(plan.inputs[0].valueSompi);
  const leave = formatSompiKas(plan.outputs[0].minSompi);
  const take = formatSompiKas(plan.outputs[1].maxSompi);
  if (!coin || !leave || !take) return '';
  const held = plan.kind === 'price' ? 'state coin' : 'fee coin';
  return `Input 0 is the ${held} of ${coin}. No other input is accepted. Output 0 stays at least ${leave} and below ${coin}. The owner output is at most ${take}. This page does not send KAS.`;
}

export function eventTerminalRows(raw = {}) {
  const s = eventSettings(raw);
  const rows = [];
  if (s.feeBps != null) {
    rows.push({ label: 'Creator fee', value: feeSentence(s.feeBps) });
    const ticOwner = s.shape === 'tictactoe' ? eventMatchFeeClaimSentence(eventMatchFeeClaim(raw)) : '';
    const guessOwner = s.shape === 'price_guess' ? eventGuessFeeClaimSentence(eventGuessFeeClaim(raw)) : '';
    const ownerValue = ticOwner || guessOwner || (
      s.shape === 'tictactoe' ? TIC_OWNER_SENTENCE
        : s.shape === 'price_guess' ? GUESS_OWNER_SENTENCE
          : OWNER_CLAIM_SENTENCE
    );
    rows.push({ label: 'Owner claim', value: ownerValue });
  }
  if (s.shape === 'price_line' && s.thresholdE8 != null) {
    const mark = formatUsdFromE8(s.thresholdE8);
    rows.push({
      label: 'Price line',
      value: `KAS at ${mark} or higher, or KAS below ${mark}.`,
    });
  }
  if (s.shape === 'price_line' && s.keepBps != null) {
    const pct = (s.keepBps / 100).toFixed(2).replace(/\.00$/, '').replace(/(\.\d)0$/, '$1');
    rows.push({
      label: 'Safety net',
      value: `The side that is wrong keeps ${pct}% of its amount.`,
    });
  }
  if (s.shape === 'price_line' || s.shape === 'price_guess') {
    rows.push({ label: 'Deposit', value: DEPOSIT_SENTENCE });
    const planNote = eventDepositPlanSentence(eventDepositPlan(raw));
    if (planNote) rows.push({ label: 'Deposit plan', value: planNote });
    const inputNote = eventDepositInputsSentence(eventDepositInputs(raw));
    if (inputNote) rows.push({ label: 'Inputs', value: inputNote });
  }
  if (s.shape === 'price_line') {
    rows.push({ label: 'Receipt', value: LINE_RECEIPT_SENTENCE });
    rows.push({ label: 'Receipts', value: RECEIPT_LIST_SENTENCE });
  }
  if (s.shape === 'price_guess') {
    rows.push({ label: 'Receipt', value: GUESS_RECEIPT_SENTENCE });
    rows.push({ label: 'Receipts', value: RECEIPT_LIST_SENTENCE });
    rows.push({ label: 'Pool', value: GUESS_POOL_SENTENCE });
    const derived = s.attestDaa == null ? null : guessCloseDaa(s.attestDaa);
    const when = !guessListedSchedule(raw)
      ? 'It is not listed, so entries cannot stop.'
      : derived == null
        ? `Entries stop ${DAY_DAA} blocks before the attestation block score.`
        : `Entries stop at block score ${derived}, which is ${DAY_DAA} blocks before attestation ${s.attestDaa}.`;
    rows.push({
      label: 'Guess close',
      value: `${when} That is 24 hours at ${MAINNET_BPS} blocks a second. The guess is to the nearest cent.`,
    });
  }
  const status = eventStatusSentence(eventStateRead(raw)) || eventMatchSentence(eventMatchRead(raw));
  if (status) rows.push({ label: 'Status', value: status });
  const listedNote = eventReceiptSentence(raw);
  if (listedNote) rows.push({ label: 'Listed', value: listedNote });
  if (raw.coinRead) rows.push({ label: 'Coin read', value: raw.coinRead });
  const guessCoin = eventGuessOneInputs(raw);
  const guessCoinNote = eventGuessOneInputsSentence(guessCoin);
  const sealNote = eventGuessSealSentence(eventGuessSeal(raw));
  if (sealNote) rows.push({ label: 'Seal', value: sealNote });
  if (guessCoinNote && guessCoin.kind === 'seal') rows.push({ label: 'Seal coins', value: guessCoinNote });
  const attestNote = eventGuessAttestSentence(eventGuessAttest(raw));
  if (attestNote) rows.push({ label: 'Attest', value: attestNote });
  if (guessCoinNote && guessCoin.kind === 'attest') rows.push({ label: 'Attest coins', value: guessCoinNote });
  const closeNote = eventLineCloseSentence(eventLineClose(raw));
  if (closeNote) rows.push({ label: 'Close', value: closeNote });
  const proposalNote = eventLineProposeSentence(eventLinePropose(raw));
  if (proposalNote) rows.push({ label: 'Proposal', value: proposalNote });
  const finalNote = eventLineFinalSentence(eventLineFinal(raw));
  if (finalNote) rows.push({ label: 'Final', value: finalNote });
  const lineRefundNote = eventLineRefundSentence(eventLineRefund(raw));
  if (lineRefundNote) rows.push({ label: 'Refund', value: lineRefundNote });
  const clockNote = eventLineClockInputsSentence(eventLineClockInputs(raw));
  if (clockNote) rows.push({ label: 'Clock coins', value: clockNote });
  const finalizeQuote = eventGuessFinalize(raw);
  const finalizeNote = eventGuessFinalizeSentence(finalizeQuote);
  const payCoinQuote = eventLinePayCoin(raw);
  const payNote = eventPaySentence(eventPayQuote(raw));
  if (payNote && !(finalizeQuote && finalizeQuote.accepted === false) && !(payCoinQuote && payCoinQuote.accepted === false)) {
    rows.push({ label: 'Pay', value: payNote });
  }
  const payCoinNote = eventLinePayCoinSentence(payCoinQuote);
  if (payCoinNote) rows.push({ label: 'Pay coin', value: payCoinNote });
  const receiptMoveNote = eventReceiptMoveSentence(eventReceiptMove(raw));
  if (receiptMoveNote) rows.push({ label: 'Receipt move', value: receiptMoveNote });
  const receiptCoinNote = eventReceiptInputsSentence(eventReceiptInputs(raw));
  if (receiptCoinNote) rows.push({ label: 'Receipt coins', value: receiptCoinNote });
  if (finalizeNote) rows.push({ label: 'Finalize', value: finalizeNote });
  if (guessCoinNote && guessCoin.kind === 'finalize') rows.push({ label: 'Finalize coins', value: guessCoinNote });
  const releaseNote = eventGuessReleaseSentence(eventGuessRelease(raw));
  if (releaseNote) rows.push({ label: 'Release', value: releaseNote });
  if (s.shape === 'price_guess') {
    const nearest = eventNearestCentSentence(raw.priceE8 ?? raw.price_e8);
    if (nearest) rows.push({ label: 'Nearest cent', value: nearest });
    const closerNote = eventGuessCloserSentence(eventGuessCloser(raw));
    if (closerNote) rows.push({ label: 'Closer', value: closerNote });
  }
  if (s.shape === 'tictactoe') {
    const joinNote = eventMatchJoinSentence(eventMatchJoin(raw));
    if (joinNote) rows.push({ label: 'Join', value: joinNote });
    const joinCoinNote = eventMatchJoinInputsSentence(eventMatchJoinInputs(raw));
    if (joinCoinNote) rows.push({ label: 'Join coins', value: joinCoinNote });
    const cancelNote = eventMatchCancelSentence(eventMatchCancel(raw));
    if (cancelNote) rows.push({ label: 'Cancel', value: cancelNote });
    const refundNote = eventMatchRefundSentence(eventMatchRefund(raw));
    if (refundNote) rows.push({ label: 'Refund', value: refundNote });
    const moveNote = eventMatchMoveSentence(eventMatchMove(raw));
    if (moveNote) rows.push({ label: 'Move', value: moveNote });
    const resignNote = eventMatchResignSentence(eventMatchResign(raw));
    if (resignNote) rows.push({ label: 'Resign', value: resignNote });
    const timeoutNote = eventMatchTimeoutSentence(eventMatchTimeout(raw));
    if (timeoutNote) rows.push({ label: 'Timeout', value: timeoutNote });
    const stateCoinNote = eventMatchStateInputsSentence(eventMatchStateInputs(raw));
    if (stateCoinNote) rows.push({ label: 'State coin', value: stateCoinNote });
    const claimNote = eventMatchClaimSentence(eventMatchClaim(raw));
    if (claimNote) rows.push({ label: 'Claim', value: claimNote });
    const claimCoinNote = eventMatchClaimInputsSentence(eventMatchClaimInputs(raw));
    if (claimCoinNote) rows.push({ label: 'Claim coins', value: claimCoinNote });
  }
  const ownerCoinNote = eventOwnerCoinsSentence(eventOwnerCoins(raw));
  if (ownerCoinNote) rows.push({ label: 'Owner coins', value: ownerCoinNote });
  if (s.shape === 'chess' || s.shape === 'tictactoe' || s.shape === 'matched') {
    rows.push({ label: 'Matches', value: MATCH_SENTENCE });
  }
  return rows;
}

function normalizeStatus(status) {
  if (status === 'active') return 'live';
  return status;
}

/** Rows from GET /api/chess/table/:hash/games. Unknown statuses are left out. */
export function rowsFromGameIndex(games) {
  if (!Array.isArray(games)) return [];
  const out = [];
  for (const game of games) {
    const id = String(game?.covenant_id || game?.covenantId || '').trim().toLowerCase();
    if (!HASH.test(id)) continue;
    const status = normalizeStatus(game?.status);
    if (status !== 'waiting' && status !== 'live' && status !== 'ended') continue;
    out.push({
      covenantId: id,
      status,
      deposit: game?.deposit_sompi ?? game?.deposit,
    });
  }
  return out;
}

/** Waiting and live coins of one script. A repeated coin id is kept once. */
export function listMatches(rows, templateHash = '') {
  const seen = new Set();
  const clean = [];
  const hash = String(templateHash || '').trim().toLowerCase();
  for (const row of Array.isArray(rows) ? rows : []) {
    const id = String(row?.covenantId || row?.covenant_id || row?.id || '').trim().toLowerCase();
    if (!HASH.test(id) || seen.has(id)) continue;
    seen.add(id);
    clean.push({
      ...row,
      covenantId: id,
      status: normalizeStatus(row?.status),
      templateHash: String(row?.templateHash || hash).trim().toLowerCase(),
      deposit: row?.deposit ?? row?.deposit_sompi ?? row?.amountSompi,
    });
  }
  if (HASH.test(hash)) return gamesOfTable({ templateHash: hash }, clean);
  return {
    waiting: clean.filter((row) => row.status === 'waiting'),
    live: clean.filter((row) => row.status === 'live'),
    ended: clean.filter((row) => row.status === 'ended'),
  };
}

/** The same coin line the match list shows. The full coin id is not included. */
export function listedCoinText(row) {
  const id = String(row?.covenantId || '');
  const short = id.length < 12 ? id : `${id.slice(0, 8)}...${id.slice(-4)}`;
  const raw = row?.deposit ?? row?.amountSompi;
  if (raw == null || raw === '') return short;
  try {
    const n = BigInt(raw);
    if (n < 0n) return short;
    const whole = n / 100000000n;
    const frac = (n % 100000000n).toString().padStart(8, '0').replace(/0+$/, '');
    const amount = frac ? `${whole}.${frac} KAS` : `${whole} KAS`;
    return `${short}, ${amount}`;
  } catch {
    return short;
  }
}

/** Waiting and live lines for a supplied coin list. A missing list adds nothing. */
export function eventIndexLines(shape, live = null, templateHash = '') {
  const indexed = shape === 'chess' || shape === 'tictactoe' || shape === 'matched'
    || shape === 'price_line' || shape === 'price_guess';
  if (!indexed || !live || typeof live !== 'object' || Array.isArray(live) || !Array.isArray(live.matches)) {
    return [];
  }
  const hash = live.templateHash || live.template_hash || templateHash || '';
  const listed = listMatches(live.matches, hash);
  const matchedGame = shape === 'chess' || shape === 'tictactoe' || shape === 'matched';
  const note = matchedGame
    ? 'Each row is one coin. A join must match the amount on that coin.'
    : 'Each row is one coin of this script. This page does not send KAS.';
  const group = (label, rows) => ({
    label,
    value: rows.length ? rows.map((row) => listedCoinText(row)).join('. ') : 'None indexed on this page yet.',
  });
  return [
    group('Waiting', listed.waiting),
    group('Live', listed.live),
    { label: 'Coins', value: note },
  ];
}
