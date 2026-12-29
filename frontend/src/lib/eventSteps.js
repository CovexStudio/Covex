// eventSteps.js - every step after the deposits for price_event, pool_event and guess_cent.
//
// Each function returns the prepare-move body the server turns into an unsigned plan. The
// numbers follow the contract text line by line (price_event.sil, guess_cent.sil): the script
// refuses any other next state or output, and the server engine replays every signed or keyless
// transaction before a Send button appears. Nothing here decides an outcome.
import { NETWORK_FEE_SOMPI, RECEIPT_VALUE_SOMPI, p2pkScript } from './gamePlay.js';
import { roundFields } from './eventRound.js';
import { keyHex } from './keyHex.js';
import { safeUint } from './exactUint.js';

function units(value, label) {
  const n = safeUint(value);
  if (n === null) throw new Error(`Invalid ${label}. Reload the event and check the receipt.`);
  return n;
}

/* * Keyless guess_pips propose verifies a price signature (~150k units, budget 17). */
export const PIPS_PROPOSE_FEE_SOMPI = 3000000;
export function pipsStepFee(entry, networkFee = NETWORK_FEE_SOMPI) {
  return Math.max(networkFee, entry === 'propose' ? PIPS_PROPOSE_FEE_SOMPI : 0);
}


export const UNIT = 1000000;
/** A guess_cent v9 sweep is offered only when the vault share is at least this much (0.1 KAS), so the two output spend stays well inside the storage mass limit. */
export const CENT_SWEEP_MIN_SOMPI = 10000000;

/** The fee vault hash a v9 event carries (init_fee_vault in the ctor, fee_vault in the state), or '' for a v8 event. */
export function feeVaultOf(row) {
  const v = keyHex(row?.ctor_values?.init_fee_vault ?? row?.state?.fee_vault);
  return /^[0-9a-f]{64}$/.test(v) ? v : '';
}

/** What guess_cent v9 sweep leaves in the coin (ceil of one percent, the script's (value + 99) / 100) and sends to the vault. */
export function centSweepSplit(valueSompi, networkFee = NETWORK_FEE_SOMPI) {
  const value = Number(valueSompi);
  const leave = Math.floor((value + 99) / 100);
  const taken = value - leave;
  return { leave, taken, out: taken - networkFee };
}
const CENT = 1000000; // 1 cent in price_e8
const HALF = 500000;

/** Read a little endian 8 byte sign magnitude script number. */
function num8(bytes, at) {
  let v = 0n;
  for (let i = 7; i >= 0; i -= 1) v = (v << 8n) | BigInt(bytes[at + i] & (i === 7 ? 0x7f : 0xff));
  if (v > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('The receipt value is outside the exact range.');
  return Number((bytes[at + 7] & 0x80) ? -v : v);
}

function hexBytes(hex) {
  const s = String(hex || '');
  if (!/^([0-9a-f]{2})*$/i.test(s)) throw new Error('The receipt redeem is not hex.');
  return Uint8Array.from(s.match(/../g) || [], (b) => parseInt(b, 16));
}

/** The receipt state after its 1 byte prefix: side or cents, amount, owner. */
export function readReceipt(redeemHex) {
  const b = hexBytes(redeemHex);
  if (b.length < 52 || b[1] !== 0x08 || b[10] !== 0x08 || b[19] !== 0x20) throw new Error('This is not a receipt of these events.');
  const owner = Array.from(b.slice(20, 52), (x) => x.toString(16).padStart(2, '0')).join('');
  return { choice: num8(b, 2), amount: num8(b, 11), owner };
}

function textHex(s) {
  return Array.from(new TextEncoder().encode(String(s)), (x) => x.toString(16).padStart(2, '0')).join('');
}

/* * The witness args of one signed koracle round ("koracle-price:v2:KAS-USD:price:conf:ts:round"). */
export function roundArgs(round) {
  const [price, conf, ts, n] = roundFields(round);
  return { price_e8: Number(price), ts: Number(ts), args: { price_s: textHex(price), conf_s: textHex(conf), ts_s: textHex(ts), round_s: textHex(n), rs: String(round.signature || '') } };
}

export function centsOf(priceE8) {
  return Math.floor((Number(priceE8) + HALF) / CENT);
}

export function pipsOf(priceE8) {
  return Math.floor((Number(priceE8) + 5000) / 10000);
}

// The script floors each basis-point share before sharing the remainder.
// The product can exceed the exact Number range even for safe sompi inputs.
function receiptOwed(st, cv, receipt, totals) {
  const phase = units(st.phase, 'phase');
  const choice = units(receipt.choice, 'receipt choice');
  const amount = units(receipt.amount, 'receipt amount');
  const pools = totals.map(v => BigInt(units(v, 'pool total')));
  if (!amount || choice >= pools.length || BigInt(amount) > pools[choice]) throw new Error('Receipt does not match these event totals.');
  if (phase === 4) return { owed: amount, feeUnits: 0 };
  const side = units(st.prop_side, 'outcome');
  if (phase !== 3 || side >= pools.length) throw new Error('A final outcome is required to calculate this payout.');
  const tw = pools[side];
  if (!tw) return { owed: amount, feeUnits: 0 };
  const keep = BigInt(units(cv.keep_bps, 'retained share'));
  const fee = BigInt(units(cv.fee_bps, 'fee share'));
  if (keep + fee > 10000n) throw new Error('The retained share and fee exceed the other pools.');
  const other = pools.reduce((a, b) => a + b, 0n) - tw;
  const feeUnits = other * fee / 10000n;
  const shared = other - other * keep / 10000n - feeUnits;
  const principal = BigInt(amount);
  const owed = choice === side ? principal + principal * shared / tw : principal * keep / 10000n;
  return { owed: units(owed, 'payout'), feeUnits: units(feeUnits, 'fee') };
}

export function priceOwed(state, cv, receipt) {
  return receiptOwed(state, cv, receipt, [state.total_h, state.total_b]);
}

export function poolSideOf(priceE8, cv) {
  const p = units(priceE8, 'price');
  const [low, middle, high] = [cv.t1_e8, cv.t2_e8, cv.t3_e8].map(v => units(v, 'price threshold'));
  if (low >= middle || middle >= high) throw new Error('The price thresholds must be strictly increasing.');
  return p < low ? 0 : p < middle ? 1 : p < high ? 2 : 3;
}

export function poolOwed(state, cv, receipt) {
  return receiptOwed(state, cv, receipt, [state.p0, state.p1, state.p2, state.p3]);
}

/** Which entry ctor value a step's lock time must reach. */
export const LOCK_OF = {
  price_event: { close: 'close_daa', finalize: 'finalize_daa', to_refund: 'refund_daa' },
  pool_event: { close: 'close_daa', finalize: 'finalize_daa', to_refund: 'refund_daa' },
  guess_cent: { seal: 'close_daa', attest: 'attest_daa', finalize: 'finalize_daa', return_seed: 'finalize_daa' },
  guess_pips: { seal: 'close_daa', propose: 'attest_daa', finalize: 'finalize_daa', to_refund: 'refund_daa', no_winner: 'pay_daa', pay: 'pay_daa', return_seed: 'pay_daa' },
};

/** True for steps where the wallet adds one signed fee input (the coin value stays exactly). */
export function stepNeedsFeeCoin(kind, entry, row = null) {
  if (kind === 'guess_cent') return entry === 'seal' || entry === 'attest';
  if (kind === 'guess_pips' && ['seal', 'propose', 'finalize', 'to_refund', 'no_winner'].includes(entry)) {
    const val = Number(row?.current_coin?.value_sompi || 0);
    const pool = Number(row?.state?.pool || 0);
    return val > 0 && val - pipsStepFee(entry) < pool * UNIT;
  }
  return false;
}

/**
 * The prepare-move body for one step. `receipt` is { tx_id, index, value_sompi, redeem_hex } for
 * pay, improve and release; `round` is a signed koracle round for propose and attest.
 */
export function eventStepBody(kind, row, entry, { receipt, round, networkFee = NETWORK_FEE_SOMPI } = {}) {
  const st = row?.state || {};
  const cv = row?.ctor_values || {};
  const coin = row?.current_coin || {};
  const value = units(coin.value_sompi, 'event coin value');
  networkFee = units(networkFee, 'network fee');
  const body = { covenant_id: row.covenant_id, coin_tx_id: coin.tx_id, coin_index: Number(coin.index || 0), coin_value_sompi: value, redeem_hex: row.redeem_hex, entry, args: {} };
  const lockName = LOCK_OF[kind]?.[entry];
  if (lockName) {
    if (cv[lockName] == null) throw new Error(`This listing does not carry ${lockName} yet. Reload the page.`);
    body.lock_time = units(cv[lockName], 'lock time');
  }
  const succ = (next, v) => { body.next_state = next; body.successor_value_sompi = units(v, 'remaining balance'); };
  const pay = (ownerXonly, v) => {
    if (!units(v, 'payout')) throw new Error('This payout is smaller than the network fee.');
    // init_owner comes as a byte list from the API, state owners as hex: one reading for both.
    (body.outputs ||= []).push({ script_public_key_hex: p2pkScript(keyHex(ownerXonly)), value_sompi: v });
  };
  const rc = receipt ? { ...readReceipt(receipt.redeem_hex) } : null;
  if (receipt?.covenant_id != null && receipt.covenant_id !== row.covenant_id) throw new Error('This receipt belongs to a different event.');
  if (receipt) body.receipt = { tx_id: receipt.tx_id, index: units(receipt.index, 'receipt index'), value_sompi: units(receipt.value_sompi, 'receipt value'), redeem_hex: receipt.redeem_hex };
  const needReceipt = () => {
    if (!rc) throw new Error(`${entry} needs a receipt coin.`);
    if (kind === 'guess_cent' || kind === 'guess_pips') {
      if (body.receipt.value_sompi !== RECEIPT_VALUE_SOMPI || rc.choice < 0 || !rc.amount ||
          (kind === 'guess_cent' && (rc.choice > 1000000000 || rc.amount < 100))) {
        throw new Error('This guess receipt does not match the contract.');
      }
    }
  };
  const winnerFee = (pool, fee) => {
    const bps = units(fee, 'fee share');
    if (units(st.best_set, 'winner flag') !== 1 || bps > 5000) throw new Error('Check the winner and fee before paying.');
    return units(BigInt(units(pool, 'pool total')) * BigInt(bps) / 10000n, 'fee');
  };
  if (kind === 'price_event' || kind === 'pool_event') {
    const pool = kind === 'pool_event';
    const keep = value - networkFee;
    if (entry === 'close') { succ({ phase: 1, claimed: 0, prop_side: -1, prop_ts: 0 }, keep); return body; }
    if (entry === 'propose') {
      const r = roundArgs(round);
      body.args = r.args;
      succ({ phase: 2, claimed: 0, prop_side: pool ? poolSideOf(r.price_e8, cv) : (r.price_e8 >= units(cv.threshold_e8, 'price threshold') ? 0 : 1), prop_ts: r.ts }, keep);
      return body;
    }
    if (entry === 'finalize') { succ({ phase: 3 }, keep); return body; }
    if (entry === 'to_refund') { succ({ phase: 4, claimed: 0, prop_side: -1, prop_ts: 0 }, keep); return body; }
    if (entry === 'pay') {
      needReceipt();
      const { owed, feeUnits } = (pool ? poolOwed : priceOwed)(st, cv, rc);
      const owedSompi = units(owed * UNIT, 'payout');
      const rin = units(receipt.value_sompi, 'receipt value');
      const claimed = units(st.claimed, 'claim count');
      const n = pool ? units(st.n, 'receipt count') : units(st.n_h, 'higher count') + units(st.n_b, 'lower count');
      if (claimed >= n || !Number.isSafeInteger(n) || !rin) throw new Error('Check the outstanding receipts before paying.');
      units(value + rin, 'combined value');
      if (claimed + 1 === n && feeUnits === 0) { pay(rc.owner, value + rin - networkFee); return body; }
      if (claimed + 1 === n && BigInt(value - owedSompi) < BigInt(feeUnits) * BigInt(UNIT)) {
        throw new Error('The remaining balance is below the required fee reserve.');
      }
      succ({ claimed: claimed + 1 }, value - owedSompi);
      pay(rc.owner, owedSompi + rin - networkFee);
      return body;
    }
  }
  if (kind === 'guess_cent') {
    if (entry === 'seal') { succ({ phase: 1 }, value); return body; }
    if (entry === 'attest') {
      const r = roundArgs(round);
      body.args = r.args;
      succ({ phase: 2, settled: centsOf(r.price_e8) }, value);
      return body;
    }
    if (entry === 'improve') {
      needReceipt();
      succ({ best_cents: rc.choice, best_distance: Math.abs(rc.choice - Number(st.settled)), best_set: 1, best_owner: rc.owner }, value);
      pay(rc.owner, RECEIPT_VALUE_SOMPI - networkFee);
      return body;
    }
    if (entry === 'finalize') {
      const pool = units(st.pool, 'pool total');
      if (value !== pool * UNIT) throw new Error('The event balance does not match this pool.');
      const feeUnits = winnerFee(pool, st.fee_bps ?? cv.fee_bps ?? row.fee_bps);
      succ({ phase: 3 }, feeUnits * UNIT);
      pay(st.best_owner, (pool - feeUnits) * UNIT - networkFee);
      return body;
    }
    if (entry === 'release') { needReceipt(); succ({}, value); pay(rc.owner, RECEIPT_VALUE_SOMPI - networkFee); return body; }
    if (entry === 'return_seed') { pay(cv.init_owner, value - networkFee); return body; }
    if (entry === 'sweep') {
      // guess_cent_v9.sil sweep: the fee coin after the pay entry. Two outputs: the coin keeps ceil(value / 100)
      // with the same state, and the rest goes to P2SH(fee_vault), the creator's fee vault the listing checked.
      const vault = feeVaultOf(row);
      if (!vault) throw new Error('This event has no fee vault, so there is nothing to sweep.');
      if (Number(st.phase) !== 3) throw new Error('The fee is swept after the closest guess is paid.');
      const { leave, out } = centSweepSplit(value, networkFee);
      if (out < CENT_SWEEP_MIN_SOMPI) throw new Error('The fee in this coin is too small to sweep yet.');
      succ({}, leave);
      (body.outputs ||= []).push({ script_public_key_hex: `aa20${vault}87`, value_sompi: out });
      return body;
    }
  }
  if (kind === 'guess_pips') {
    const pool = Number(st.pool);
    const stepFee = pipsStepFee(entry, networkFee);
    const keep = value - stepFee >= pool * UNIT ? value - stepFee : value;
    if (entry === 'seal') { succ({ phase: 1 }, keep); return body; }
    if (entry === 'propose') {
      const r = roundArgs(round);
      body.args = r.args;
      succ({ phase: 2, settled: pipsOf(r.price_e8), prop_ts: r.ts }, keep);
      return body;
    }
    if (entry === 'finalize') { succ({ phase: 3 }, keep); return body; }
    if (entry === 'to_refund') { succ({ phase: 5 }, keep); return body; }
    if (entry === 'no_winner') { succ({ phase: 5 }, keep); return body; }
    if (entry === 'improve') {
      needReceipt();
      succ({ best_pips: rc.choice, best_distance: Math.abs(rc.choice - Number(st.settled)), best_set: 1, best_owner: rc.owner }, value);
      pay(rc.owner, RECEIPT_VALUE_SOMPI - networkFee);
      return body;
    }
    if (entry === 'pay') {
      const feeUnits = winnerFee(st.pool, cv.fee_bps ?? row.fee_bps);
      succ({ phase: 4 }, feeUnits * UNIT);
      pay(st.best_owner, value - feeUnits * UNIT - networkFee);
      return body;
    }
    if (entry === 'release') {
      needReceipt();
      const back = units(st.phase, 'phase') === 5 ? units(cv.stake, 'stake') : 0;
      if (st.phase === 5 && (!back || back !== rc.amount)) throw new Error('This receipt does not match the refund amount.');
      if (back > 0) succ({ pool: pool - back }, value - back * UNIT);
      else succ({}, value);
      pay(rc.owner, back * UNIT + RECEIPT_VALUE_SOMPI - networkFee);
      return body;
    }
    if (entry === 'return_seed') { pay(cv.init_owner, value - networkFee); return body; }
  }
  throw new Error(`${entry} is not a step of ${kind}.`);
}

/** Steps that spend one receipt coin next to the event coin. Every other step is keyless and needs no receipt. */
const RECEIPT_ENTRIES = new Set(['pay', 'improve', 'release']);
export function stepNeedsReceipt(kind, entry) {
  // A guess pool pays its closest guess from the pool coin alone (guess_pips.sil pay: one covenant input).
  if (kind === 'guess_pips' && entry === 'pay') return false;
  return RECEIPT_ENTRIES.has(entry);
}

/** Which steps the page offers now, from the chain state and the DAA score. */
export function availableSteps(kind, row, daa) {
  const st = row?.state || {};
  const cv = row?.ctor_values || {};
  const now = safeUint(daa);
  const at = n => now !== null && safeUint(cv[n]) !== null && now >= safeUint(cv[n]);
  const p = safeUint(st.phase);
  if (p === null) return [];
  const out = [];
  if (kind === 'price_event' || kind === 'pool_event') {
    if (p === 0 && at('close_daa')) out.push('close');
    if (p <= 2) out.push('propose');
    if (p === 2 && at('finalize_daa')) out.push('finalize');
    if ((p === 0 || p === 1) && at('refund_daa')) out.push('to_refund');
    if (p === 3 || p === 4) out.push('pay');
  } else if (kind === 'guess_cent') {
    if (p === 0 && at('close_daa')) out.push('seal');
    if (p === 1 && at('attest_daa')) out.push('attest');
    if (p === 2) out.push('improve');
    if (p === 2 && Number(st.best_set) === 1 && at('finalize_daa')) out.push('finalize');
    if (p === 3) out.push('release');
    if (cv.init_pool != null && Number(st.pool) === Number(cv.init_pool) && at('finalize_daa')) out.push('return_seed');
    // v9: anyone may send the fee coin's share to the creator's fee vault once the closest guess is paid.
    if (p === 3 && feeVaultOf(row) && centSweepSplit(row?.current_coin?.value_sompi).out >= CENT_SWEEP_MIN_SOMPI) out.push('sweep');
  } else if (kind === 'guess_pips') {
    if (p === 0 && at('close_daa')) out.push('seal');
    if ((p === 1 || p === 2) && at('attest_daa')) out.push('propose');
    if (p === 2 && at('finalize_daa')) out.push('finalize');
    if ((p === 0 || p === 1) && at('refund_daa')) out.push('to_refund');
    if (p === 3) out.push('improve');
    if (p === 3 && Number(st.best_set) === 1 && at('pay_daa')) out.push('pay');
    if (p === 3 && safeUint(st.best_set) === 0 && at('pay_daa')) out.push('no_winner');
    if (p === 4 || p === 5) out.push('release');
    if (p !== 4 && cv.init_pool != null && Number(st.pool) === Number(cv.init_pool) && at('pay_daa')) out.push('return_seed');
  }
  return out;
}

/** Receipts this browser made, kept so the payout can be sent later (anyone may send it). */
const KEY = 'covex.event.receipts.v1';
// Mutations must never replace a list we could not read. Accessing the
// localStorage property itself may throw in a storage-restricted browser.
function receiptList(storage) {
  const all = JSON.parse(storage?.getItem(KEY) ?? '[]');
  if (!Array.isArray(all) || !all.every(r => r && typeof r === 'object' && !Array.isArray(r))) {
    throw new Error('Unreadable receipt history.');
  }
  return all;
}
function samePoint(a,b) {
  return a.tx_id === b.tx_id && Number(a.index) === Number(b.index);
}
export function loadReceipts(covenantId, storage) {
  try {
    return receiptList(storage ?? globalThis.localStorage).filter(r => !covenantId || r.covenant_id === covenantId);
  } catch { return []; }
}
export function saveReceipt(r, storage) {
  try {
    const store = storage ?? globalThis.localStorage;
    const all = receiptList(store).filter(x => !samePoint(x,r));
    all.push(r);
    store.setItem(KEY, JSON.stringify(all.slice(-200)));
    return true;
  } catch { return false; }
}
// Node acceptance is not final. Keep only the original local record, adding
// a lookup hint. A server-listed receipt never creates new local history.
export function markReceiptSubmitted(r, txid, storage) {
  if (!/^[0-9a-f]{64}$/i.test(txid)) return false;
  try {
    const store = storage ?? globalThis.localStorage;
    const all = receiptList(store);
    const saved = all.find(x => samePoint(x,r) && x.covenant_id === r.covenant_id &&
      x.redeem_hex === r.redeem_hex && Number(x.value_sompi) === Number(r.value_sompi));
    if (!saved) return false;
    saved.submitted_tx_id = txid;
    store.setItem(KEY, JSON.stringify(all));
    return true;
  } catch { return false; }
}
export function dropReceipt(r, storage) {
  try {
    const store = storage ?? globalThis.localStorage;
    store.setItem(KEY, JSON.stringify(receiptList(store).filter(x => !samePoint(x,r))));
  } catch { /* leave original data intact */ }
}
