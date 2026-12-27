import { describe, expect, it } from 'vitest';
import { priceOwed, poolOwed, poolSideOf, readReceipt, availableSteps, eventStepBody } from '../eventSteps.js';
import { NETWORK_FEE_SOMPI } from '../gamePlay.js';

const cv = { keep_bps: 0, fee_bps: 0, close_daa: 50, finalize_daa: 100, refund_daa: 150, t1_e8: 10, t2_e8: 20, t3_e8: 30 };
const stakes = { phase: 3, prop_side: 0, total_h: 1000000001, total_b: 2000000102 };
const pools = { phase: 3, prop_side: 0, p0: stakes.total_h, p1: stakes.total_b, p2: 0, p3: 0 };
const claim = { choice: 0, amount: 10000000 };
const u64 = n => { const buf = Buffer.alloc(8); buf.writeBigUInt64LE(BigInt(n)); return buf.toString('hex'); };
const receipt = { tx_id: 'fa'.repeat(32), index: 1, value_sompi: 10000000, redeem_hex: '6b08' + u64(0) + '08' + u64(100) + '20' + 'ab'.repeat(32) + '6c' };
const row = { current_coin: { value_sompi: 300000000, index: 0, tx_id: 'cc'.repeat(32) }, ctor_values: cv, state: { phase: 3, prop_side: 0, total_h: 200, total_b: 100, claimed: 0, n_h: 2, n_b: 1 } };

describe.each([['price', priceOwed, stakes], ['pool', poolOwed, pools]])('%s receipt settlement', (_, quote, state) => {
  it('floors the proportional share once, with exact intermediate products', () => {
    // The rational product is one numerator unit short of the next whole unit.
    expect(10000000n * 2000000102n % 1000000001n).toBe(1000000000n);
    expect(quote(state, cv, claim)).toEqual({ owed: 30000000, feeUnits: 0 });
  });
  it('rejects unknown outcomes, out-of-pool receipts and invalid fee shares', () => {
    for (const prop_side of [true, null, 4, -1, 0.1, '']) expect(() => quote({ ...state, prop_side }, cv, claim)).toThrow();
    for (const field of [{ choice: 4 }, { amount: 0 }, { amount: 1000000002 }]) expect(() => quote(state, cv, { ...claim, ...field })).toThrow();
    for (const field of [{ keep_bps: 10001 }, { fee_bps: null }, { fee_bps: -1 }]) expect(() => quote(state, { ...cv, ...field }, claim)).toThrow();
  });
  it('refunds principal without interpreting the sentinel outcome', () => {
    expect(quote({ ...state, phase: 4, prop_side: -1 }, cv, claim)).toEqual({ owed: claim.amount, feeUnits: 0 });
  });
});

it('rejects missing prices, unordered lines and imprecise or truncated receipt witnesses', () => {
  for (const price of [null, undefined, -1, NaN, true, '']) expect(() => poolSideOf(price, cv)).toThrow();
  expect(() => poolSideOf(5, { ...cv, t1_e8: 20 })).toThrow();
  expect(() => readReceipt(receipt.redeem_hex.slice(0, -4))).toThrow();
  expect(() => readReceipt(receipt.redeem_hex.replace(u64(100), u64(9007199254740993n)))).toThrow();
});

it('rejects nonterminal and exhausted claims or claims that overdraw the event output', () => {
  for (const state of [{ phase: 0 }, { phase: 2 }, { claimed: 3 }, { n_h: null }]) {
    expect(() => eventStepBody('price_event', { ...row, state: { ...row.state, ...state } }, 'pay', { receipt })).toThrow();
  }
  expect(() => eventStepBody('price_event', { ...row, current_coin: { ...row.current_coin, value_sompi: 3000000 } }, 'pay', { receipt })).toThrow();
});

it('accounts for the receipt input, payout, successor and fee exactly once', () => {
  const b = eventStepBody('price_event', row, 'pay', { receipt });
  expect(b.next_state).toEqual({ claimed: 1 });
  expect(b.outputs[0].value_sompi).toBe(150000000 + receipt.value_sompi - NETWORK_FEE_SOMPI);
  expect(b.outputs[0].value_sompi + b.successor_value_sompi + NETWORK_FEE_SOMPI).toBe(row.current_coin.value_sompi + receipt.value_sompi);
});

it.each([['close', 0, 50], ['finalize', 2, 100], ['to_refund', 1, 150]])('%s observes exact DAA boundary with no synthetic maturity', (action, phase, lock) => {
  const at = daa => availableSteps('price_event', { ...row, state: { phase } }, daa).includes(action);
  expect([lock - 1, lock, lock + 1].map(at)).toEqual([false, true, true]);
  for (const daa of [Infinity, true, '1e12', null]) expect(at(daa)).toBe(false);
});

it('reserves the advertised fee on the last receipt and returns the full remainder only if fee-free', () => {
  const end = { ...row, state: { ...row.state, claimed: 2 }, current_coin: { ...row.current_coin, value_sompi: 150000003 } };
  const last = eventStepBody('price_event', end, 'pay', { receipt });
  expect(last.successor_value_sompi).toBeUndefined();
  expect(last.outputs[0].value_sompi).toBe(150000003 + receipt.value_sompi - NETWORK_FEE_SOMPI);
  const withFee = { ...end, ctor_values: { ...cv, fee_bps: 1000 } };
  expect(() => eventStepBody('price_event', withFee, 'pay', { receipt })).toThrow(/fee reserve/);
  const exact = { ...withFee, current_coin: { ...row.current_coin, value_sompi: 155000000 } };
  expect(eventStepBody('price_event', exact, 'pay', { receipt }).successor_value_sompi).toBe(10000000);
});

it('rejects a fabricated winner, mismatched pool or guess receipt before review', () => {
  const guess = { ...row, state: { phase:2, pool:300, best_set:1, best_owner:'aa'.repeat(32), fee_bps:500 } };
  const result = eventStepBody('guess_cent', guess, 'finalize');
  expect(result.outputs[0].value_sompi + result.successor_value_sompi + NETWORK_FEE_SOMPI).toBe(300000000);
  for (const change of [{best_set:0},{best_set:true},{pool:299},{fee_bps:5001},{fee_bps:'5e1'}]) {
    expect(() => eventStepBody('guess_cent', {...guess,state:{...guess.state,...change}}, 'finalize')).toThrow();
  }
  const paid = { ...row, state: { ...guess.state, phase:3 } };
  expect(() => eventStepBody('guess_cent', paid, 'release', { receipt })).toThrow(/receipt/);
  expect(eventStepBody('guess_cent', paid, 'release', { receipt:{...receipt,value_sompi:50000000} }).outputs[0].value_sompi).toBe(50000000-NETWORK_FEE_SOMPI);
});

it('retains the saved receipt through acceptance without posting stale registration or replacing damaged records', async () => {
  const { saveReceipt, loadReceipts, markReceiptSubmitted } = await import('../eventSteps.js');
  const { unlistedReceipts } = await import('../receiptSync.js');
  const record={...receipt,covenant_id:'ef'.repeat(32),participant:'receipt-owner'};
  let text;
  const store={getItem:()=>text,setItem:(_,v)=>{text=v}};
  const txid='de'.repeat(32);
  saveReceipt(record,store);
  for (const change of [{tx_id:'11'.repeat(32)},{index:0},{redeem_hex:'ff'},{value_sompi:1},{covenant_id:'ab'.repeat(32)}]) {
    expect(markReceiptSubmitted({...record,...change},txid,store)).toBe(false);
  }
  expect(markReceiptSubmitted(record,'bogus',store)).toBe(false);
  expect(loadReceipts(record.covenant_id,store)).toEqual([record]);
  expect(markReceiptSubmitted(record,txid,store)).toBe(true);
  expect(loadReceipts(record.covenant_id,store)).toEqual([{...record,submitted_tx_id:txid}]);
  expect(unlistedReceipts({},loadReceipts(null,store))).toEqual([]);
  text='incomplete';
  saveReceipt(record,store);
  expect(markReceiptSubmitted(record,txid,store)).toBe(false);
  expect(text).toBe('incomplete');
});
