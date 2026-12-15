import { describe, it, expect } from 'vitest';
import { readReceipt, roundArgs, centsOf, priceOwed, eventStepBody, availableSteps, stepNeedsFeeCoin, saveReceipt, loadReceipts, dropReceipt, centSweepSplit, feeVaultOf, CENT_SWEEP_MIN_SOMPI } from '../eventSteps.js';
import { NETWORK_FEE_SOMPI } from '../gamePlay.js';

const n8 = (n) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(Math.abs(n))); if (n < 0) b[7] |= 0x80; return b.toString('hex'); };
const OWNER = 'ab'.repeat(32);
const receiptHex = (choice, amount, owner = OWNER) => `6b08${n8(choice)}08${n8(amount)}20${owner}6c7604deadbeef87`;
const row = (state, cv, value = 100000000) => ({ covenant_id: 'cd'.repeat(32), redeem_hex: '00', current_coin: { tx_id: 'ef'.repeat(32), index: 0, value_sompi: value }, state, ctor_values: cv });
const PCV = { threshold_e8: 3000000, close_daa: 1000, finalize_daa: 2000, refund_daa: 3000, keep_bps: 2500, fee_bps: 100, resolve_ts: 1, resolve_window: 600 };

describe('event steps (price_event, guess_cent), the same bodies the replay2 gate accepted (33 of 33)', () => {
  it('reads a receipt state after its one byte prefix', () => {
    expect(readReceipt(receiptHex(1, 100))).toEqual({ choice: 1, amount: 100, owner: OWNER });
    expect(readReceipt(receiptHex(-1, 5)).choice).toBe(-1);
    expect(() => readReceipt('6b00')).toThrow();
  });
  it('turns a signed koracle round into witness args', () => {
    const r = roundArgs({ message: 'koracle-price:v2:KAS-USD:2713000:3987:1795433988:4174', signature: 'aa' });
    expect(r.price_e8).toBe(2713000);
    expect(r.ts).toBe(1795433988);
    expect(r.args.price_s).toBe(Buffer.from('2713000').toString('hex'));
    expect(centsOf(2713000)).toBe(3);
    expect(centsOf(2499999)).toBe(2);
    expect(centsOf(2500000)).toBe(3);
  });
  it('owes the winner its share and the loser its kept part', () => {
    const st = { phase: 3, prop_side: 1, total_h: 200, total_b: 100, n_h: 1, n_b: 1, claimed: 0 };
    expect(priceOwed(st, PCV, { choice: 1, amount: 100 })).toEqual({ owed: 248, feeUnits: 2 });
    expect(priceOwed(st, PCV, { choice: 0, amount: 200 })).toEqual({ owed: 50, feeUnits: 2 });
    expect(priceOwed({ ...st, phase: 4 }, PCV, { choice: 0, amount: 200 }).owed).toBe(200);
  });
  it('sends lock_time for daa steps and the receipt with pay', () => {
    const b = eventStepBody('price_event', row({ phase: 0, total_h: 0, total_b: 0 }, PCV), 'close');
    expect(b.lock_time).toBe(1000);
    expect(b.next_state).toEqual({ phase: 1, claimed: 0, prop_side: -1, prop_ts: 0 });
    const st = { phase: 3, prop_side: 1, total_h: 200, total_b: 100, n_h: 1, n_b: 1, claimed: 0 };
    const rc = { tx_id: '12'.repeat(32), index: 1, value_sompi: 50000000, redeem_hex: receiptHex(1, 100) };
    const p = eventStepBody('price_event', row(st, PCV, 500000000), 'pay', { receipt: rc });
    expect(p.receipt).toEqual(rc);
    expect(p.successor_value_sompi).toBe(500000000 - 248000000);
    expect(p.next_state).toEqual({ claimed: 1 });
    expect(p.outputs[0].value_sompi).toBe(248000000 + 50000000 - NETWORK_FEE_SOMPI);
    const last = eventStepBody('price_event', row({ ...st, phase: 4, claimed: 1 }, PCV), 'pay', { receipt: rc });
    expect(last.next_state).toBeUndefined();
    expect(last.outputs[0].value_sompi).toBe(100000000 + 50000000 - NETWORK_FEE_SOMPI);
  });
  it('keeps guess_cent seal and attest at the exact value with a wallet fee input', () => {
    const cv = { close_daa: 1000, attest_daa: 2000, finalize_daa: 3000, fee_bps: 100, init_pool: 20, init_owner: OWNER, resolve_ts: 1, resolve_window: 600 };
    const s = eventStepBody('guess_cent', row({ phase: 0, pool: 420 }, cv, 420000000), 'seal');
    expect(s.successor_value_sompi).toBe(420000000);
    expect(s.lock_time).toBe(1000);
    expect(stepNeedsFeeCoin('guess_cent', 'seal')).toBe(true);
    expect(stepNeedsFeeCoin('guess_cent', 'improve')).toBe(false);
    const f = eventStepBody('guess_cent', row({ phase: 2, pool: 420, best_set: 1, best_owner: OWNER, fee_bps: 100 }, cv, 420000000), 'finalize');
    expect(f.successor_value_sompi).toBe(4000000);
    expect(f.outputs[0].value_sompi).toBe(416000000 - NETWORK_FEE_SOMPI);
    expect(availableSteps('guess_cent', row({ phase: 0, pool: 20 }, cv), 3000)).toEqual(['seal', 'return_seed']);
    expect(availableSteps('guess_cent', row({ phase: 0, pool: 20 }, cv), 999)).toEqual([]);
  });
  it('remembers receipts made in this browser', () => {
    const m = new Map(); const st = { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v) };
    const r = { covenant_id: 'cd'.repeat(32), tx_id: '12'.repeat(32), index: 1 };
    saveReceipt(r, st); saveReceipt(r, st);
    expect(loadReceipts('cd'.repeat(32), st)).toHaveLength(1);
    dropReceipt(r, st);
    expect(loadReceipts(null, st)).toHaveLength(0);
  });
});

describe('pool_event', () => {
  const cv = { t1_e8: 2000000, t2_e8: 3000000, t3_e8: 5000000, keep_bps: 2500, fee_bps: 200, close_daa: 10, finalize_daa: 20, refund_daa: 30 };
  it('puts a price in one of four pools', async () => {
    const S = await import('../eventSteps.js');
    expect([1999999, 2000000, 2999999, 3000000, 4999999, 5000000].map((p) => S.poolSideOf(p, cv))).toEqual([0, 1, 1, 2, 2, 3]);
  });
  it('pays the hit pool its share and the others the keep back, as the script does', async () => {
    const S = await import('../eventSteps.js');
    const st = { phase: 3, prop_side: 2, p0: 100, p1: 300, p2: 200, p3: 0, n: 3, claimed: 0 };
    // others 400: kept 100, fee 8, shared 292; a 200 unit winner takes 200 + 292.
    expect(S.poolOwed(st, cv, { choice: 2, amount: 200 })).toEqual({ owed: 492, feeUnits: 8 });
    expect(S.poolOwed(st, cv, { choice: 1, amount: 300 })).toEqual({ owed: 75, feeUnits: 8 });
    expect(S.poolOwed({ ...st, phase: 4 }, cv, { choice: 1, amount: 300 }).owed).toBe(300);
    expect(S.availableSteps('pool_event', { state: st, ctor_values: cv }, 25)).toEqual(['pay']);
    expect(S.availableSteps('pool_event', { state: { phase: 0 }, ctor_values: cv }, 30)).toEqual(['close', 'propose', 'to_refund']);
  });
});

describe('guess_cent v9 sweep (fee coin to the creator fee vault)', () => {
  const VAULT = 'ab'.repeat(32);
  const vaultBytes = Array.from(Buffer.from(VAULT, 'hex'));
  const cv = { close_daa: 10, attest_daa: 20, finalize_daa: 30, fee_bps: 200, init_pool: 20, init_fee_vault: vaultBytes };
  const paid = (value) => row({ phase: 3, pool: 500, best_set: 1, best_owner: OWNER }, cv, value);
  it('splits like the script: the coin keeps ceil(value / 100), the rest less the network fee goes to the vault', () => {
    expect(centSweepSplit(10000000 * 3).leave).toBe(300000);
    expect(centSweepSplit(100).leave).toBe(1);
    expect(centSweepSplit(101).leave).toBe(2);
    const value = 200000000;
    const b = eventStepBody('guess_cent', paid(value), 'sweep');
    expect(b.entry).toBe('sweep');
    expect(b.next_state).toEqual({});
    expect(b.successor_value_sompi).toBe(2000000);
    expect(b.outputs).toHaveLength(1);
    expect(b.outputs[0].script_public_key_hex).toBe(`aa20${VAULT}87`);
    expect(b.outputs[0].value_sompi).toBe(value - 2000000 - NETWORK_FEE_SOMPI);
    // the script bounds: out <= taken and out + FEE_CAP (5000000) >= taken
    const taken = value - b.successor_value_sompi;
    expect(b.outputs[0].value_sompi).toBeLessThanOrEqual(taken);
    expect(b.outputs[0].value_sompi + 5000000).toBeGreaterThanOrEqual(taken);
    expect(b.lock_time).toBeUndefined();
  });
  it('reads the vault from the state when the ctor does not carry it', () => {
    expect(feeVaultOf({ state: { fee_vault: VAULT.toUpperCase() } })).toBe(VAULT);
    expect(feeVaultOf({ ctor_values: { init_fee_vault: vaultBytes } })).toBe(VAULT);
    expect(feeVaultOf({ ctor_values: {} })).toBe('');
  });
  it('offers sweep only for a paid v9 coin with a worthwhile fee share', () => {
    expect(availableSteps('guess_cent', paid(200000000), 5)).toEqual(['release', 'sweep']);
    expect(availableSteps('guess_cent', paid(CENT_SWEEP_MIN_SOMPI), 5)).toEqual(['release']);
    expect(availableSteps('guess_cent', row({ phase: 3, pool: 500 }, { ...cv, init_fee_vault: undefined }, 200000000), 5)).toEqual(['release']);
    expect(availableSteps('guess_cent', row({ phase: 2, pool: 500, best_set: 1 }, cv, 200000000), 5)).toEqual(['improve']);
  });
  it('refuses a sweep with no vault, before payout, or when the share is too small', () => {
    expect(() => eventStepBody('guess_cent', row({ phase: 3, pool: 5 }, { ...cv, init_fee_vault: undefined }, 200000000), 'sweep')).toThrow(/no fee vault/);
    expect(() => eventStepBody('guess_cent', row({ phase: 2, pool: 5 }, cv, 200000000), 'sweep')).toThrow(/after the closest guess/);
    expect(() => eventStepBody('guess_cent', paid(5000000), 'sweep')).toThrow(/too small/);
  });
  it('does not turn price or pool events into sweepers here (the keeper does that)', () => {
    expect(() => eventStepBody('price_event', paid(200000000), 'sweep')).toThrow(/not a step/);
  });
});
