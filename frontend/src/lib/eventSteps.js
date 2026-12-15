// eventSteps.js - every step after the deposits for price_event, pool_event and guess_cent (grokbot3, owner t41u).
//
// Each function returns the prepare-move body the server turns into an unsigned plan. The
// numbers follow the contract text line by line (price_event.sil, guess_cent.sil): the script
// refuses any other next state or output, and the server engine replays every signed or keyless
// transaction before a Send button appears. Nothing here decides an outcome.
import { NETWORK_FEE_SOMPI, RECEIPT_VALUE_SOMPI, p2pkScript } from './gamePlay.js';
import { keyHex } from './keyHex.js';
/** Keyless guess_pips propose verifies a Koracle signature (~150k units, budget 17). */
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
  if (b[1] !== 0x08 || b[10] !== 0x08 || b[19] !== 0x20) throw new Error('This is not a receipt of these events.');
  const owner = Array.from(b.slice(20, 52), (x) => x.toString(16).padStart(2, '0')).join('');
  return { choice: num8(b, 2), amount: num8(b, 11), owner };
}

function textHex(s) {
  return Array.from(new TextEncoder().encode(String(s)), (x) => x.toString(16).padStart(2, '0')).join('');
}

/** The witness args of one signed koracle round ("koracle-price:v2:KAS-USD:price:conf:ts:round"). */
export function roundArgs(round) {
  const m = String(round?.message || '').split(':');
  if (m.length !== 7 || m[0] !== 'koracle-price' || m[1] !== 'v2') throw new Error('This is not a signed price round.');
  const [price, conf, ts, n] = m.slice(3);
  return { price_e8: Number(price), ts: Number(ts), args: { price_s: textHex(price), conf_s: textHex(conf), ts_s: textHex(ts), round_s: textHex(n), rs: String(round.signature || '') } };
}

export function centsOf(priceE8) {
  return Math.floor((Number(priceE8) + HALF) / CENT);
}

export function pipsOf(priceE8) {
  return Math.floor((Number(priceE8) + 5000) / 10000);
}

/** What price_event pay owes one receipt, in units (the pay entry, lines 198 to 217). */
export function priceOwed(state, cv, receipt) {
  const st = state || {};
  const side = Number(st.prop_side);
  const tw = side === 0 ? Number(st.total_h) : Number(st.total_b);
  const to = side === 0 ? Number(st.total_b) : Number(st.total_h);
  let owed = Number(receipt.amount);
  let feeUnits = 0;
  if (Number(st.phase) === 3 && tw > 0) {
    const kept = Math.floor((to * Number(cv.keep_bps)) / 10000);
    feeUnits = Math.floor((to * Number(cv.fee_bps)) / 10000);
    const shared = to - kept - feeUnits;
    if (shared < 0) throw new Error('This event cannot pay: the kept and fee shares are larger than the other side.');
    owed = Number(receipt.choice) === side ? owed + Math.floor((owed * shared) / tw) : Math.floor((owed * Number(cv.keep_bps)) / 10000);
  }
  return { owed, feeUnits };
}

/** pool_event: which of the four pools a price falls in (pool_event.sil propose). */
export function poolSideOf(priceE8, cv) {
  const p = Number(priceE8);
  if (p < Number(cv.t1_e8)) return 0;
  if (p < Number(cv.t2_e8)) return 1;
  if (p < Number(cv.t3_e8)) return 2;
  return 3;
}

/** What pool_event pay owes one receipt, in units (pool_event.sil pay). */
export function poolOwed(state, cv, receipt) {
  const st = state || {};
  const side = Number(st.prop_side);
  const pools = [0, 1, 2, 3].map((i) => Number(st[`p${i}`] || 0));
  const total = pools.reduce((a, b) => a + b, 0);
  const tw = side >= 0 && side <= 2 ? pools[side] : pools[3];
  const to = total - tw;
  let owed = Number(receipt.amount);
  let feeUnits = 0;
  if (Number(st.phase) === 3 && tw > 0) {
    const kept = Math.floor((to * Number(cv.keep_bps)) / 10000);
    feeUnits = Math.floor((to * Number(cv.fee_bps)) / 10000);
    const shared = to - kept - feeUnits;
    if (shared < 0) throw new Error('This event cannot pay: the kept and fee shares are larger than the other pools.');
    owed = Number(receipt.choice) === side ? owed + Math.floor((owed * shared) / tw) : Math.floor((owed * Number(cv.keep_bps)) / 10000);
  }
  return { owed, feeUnits };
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
  const value = Number(coin.value_sompi);
  const body = { covenant_id: row.covenant_id, coin_tx_id: coin.tx_id, coin_index: Number(coin.index || 0), coin_value_sompi: value, redeem_hex: row.redeem_hex, entry, args: {} };
  const lockName = LOCK_OF[kind]?.[entry];
  if (lockName) {
    if (cv[lockName] == null) throw new Error(`This listing does not carry ${lockName} yet. Reload the page.`);
    body.lock_time = Number(cv[lockName]);
  }
  const succ = (next, v) => { body.next_state = next; body.successor_value_sompi = v; };
  const pay = (ownerXonly, v) => {
    if (v <= 0) throw new Error('This payout is smaller than the network fee.');
    // init_owner comes as a byte list from the API, state owners as hex: one reading for both.
    (body.outputs ||= []).push({ script_public_key_hex: p2pkScript(keyHex(ownerXonly)), value_sompi: v });
  };
  const rc = receipt ? { ...readReceipt(receipt.redeem_hex) } : null;
  if (receipt) body.receipt = { tx_id: receipt.tx_id, index: Number(receipt.index || 0), value_sompi: Number(receipt.value_sompi), redeem_hex: receipt.redeem_hex };
  const needReceipt = () => { if (!rc) throw new Error(`${entry} needs a receipt coin.`); };
  if (kind === 'price_event' || kind === 'pool_event') {
    const pool = kind === 'pool_event';
    const keep = value - networkFee;
    if (entry === 'close') { succ({ phase: 1, claimed: 0, prop_side: -1, prop_ts: 0 }, keep); return body; }
    if (entry === 'propose') {
      const r = roundArgs(round);
      body.args = r.args;
      succ({ phase: 2, claimed: 0, prop_side: pool ? poolSideOf(r.price_e8, cv) : (r.price_e8 >= Number(cv.threshold_e8) ? 0 : 1), prop_ts: r.ts }, keep);
      return body;
    }
    if (entry === 'finalize') { succ({ phase: 3 }, keep); return body; }
    if (entry === 'to_refund') { succ({ phase: 4, claimed: 0, prop_side: -1, prop_ts: 0 }, keep); return body; }
    if (entry === 'pay') {
      needReceipt();
      const { owed, feeUnits } = (pool ? poolOwed : priceOwed)(st, cv, rc);
      const owedSompi = owed * UNIT;
      const rin = Number(receipt.value_sompi);
      const last = Number(st.claimed) + 1 >= (pool ? Number(st.n) : Number(st.n_h) + Number(st.n_b));
      if (last && feeUnits === 0) { pay(rc.owner, value + rin - networkFee); return body; }
      succ({ claimed: Number(st.claimed) + 1 }, value - owedSompi);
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
      const pool = Number(st.pool);
      const feeUnits = Math.floor((pool * Number(st.fee_bps ?? cv.fee_bps ?? row.fee_bps ?? 0)) / 10000);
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
      const feeUnits = Math.floor((pool * Number(cv.fee_bps ?? row.fee_bps ?? 0)) / 10000);
      succ({ phase: 4 }, feeUnits * UNIT);
      pay(st.best_owner, value - feeUnits * UNIT - networkFee);
      return body;
    }
    if (entry === 'release') {
      needReceipt();
      const back = Number(st.phase) === 5 ? Number(cv.stake) : 0;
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
  const at = (n) => daa != null && cv[n] != null && Number(daa) >= Number(cv[n]);
  const p = Number(st.phase);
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
    if (p === 1 || p === 2) out.push('propose');
    if (p === 2 && at('finalize_daa')) out.push('finalize');
    if ((p === 0 || p === 1) && at('refund_daa')) out.push('to_refund');
    if (p === 3) out.push('improve');
    if (p === 3 && Number(st.best_set) === 1 && at('pay_daa')) out.push('pay');
    if (p === 3 && Number(st.best_set) === 0 && at('pay_daa')) out.push('no_winner');
    if (p === 4 || p === 5) out.push('release');
    if (p !== 4 && cv.init_pool != null && Number(st.pool) === Number(cv.init_pool) && at('pay_daa')) out.push('return_seed');
  }
  return out;
}

/** Receipts this browser made, kept so the payout can be sent later (anyone may send it). */
const KEY = 'covex.event.receipts.v1';
export function loadReceipts(covenantId, storage = globalThis.localStorage) {
  try { return (JSON.parse(storage?.getItem(KEY) || '[]') || []).filter((r) => !covenantId || r.covenant_id === covenantId); } catch { return []; }
}
export function saveReceipt(r, storage = globalThis.localStorage) {
  try {
    const all = loadReceipts(null, storage).filter((x) => !(x.tx_id === r.tx_id && Number(x.index) === Number(r.index)));
    all.push(r);
    storage?.setItem(KEY, JSON.stringify(all.slice(-200)));
  } catch { /* private mode: the receipt stays on chain, only this list is lost */ }
}
export function dropReceipt(r, storage = globalThis.localStorage) {
  try { storage?.setItem(KEY, JSON.stringify(loadReceipts(null, storage).filter((x) => !(x.tx_id === r.tx_id && Number(x.index) === Number(r.index))))); } catch { /* ignore */ }
}
