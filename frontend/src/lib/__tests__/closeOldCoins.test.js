import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { stepNeedsReceipt, availableSteps, eventStepBody } from '../eventSteps.js';

// The finished guess pool the owner needs to close (owner t253u): phase 3, the closest guess is recorded,
// pay_daa has passed. Its pay entry spends the pool coin alone, so the page must offer it without a receipt.
const OWNER = 'f695a896ebc05babb26263c282bbb8d726c0e5418fa77298d709773145e5caeb';
const pool = {
  covenant_id: 'bc'.repeat(32), kind: 'guess_pips', redeem_hex: '00',
  current_coin: { tx_id: 'fd'.repeat(32), index: 0, value_sompi: 136000000 },
  state: { phase: 3, pool: 125, best_set: 1, best_owner: OWNER, best_pips: 300, best_distance: 55, settled: 245 },
  ctor_values: { fee_bps: 200, stake: 100, close_daa: 607797306, attest_daa: 608661306, refund_daa: 608697306, finalize_daa: 608679306, pay_daa: 608688306, init_pool: 25 },
};

describe('closing old coins: steps that need no receipt', () => {
  it('guess pool pay is keyless, every other receipt step still needs its receipt', () => {
    expect(stepNeedsReceipt('guess_pips', 'pay')).toBe(false);
    expect(stepNeedsReceipt('guess_pips', 'improve')).toBe(true);
    expect(stepNeedsReceipt('guess_pips', 'release')).toBe(true);
    expect(stepNeedsReceipt('price_event', 'pay')).toBe(true);
    expect(stepNeedsReceipt('pool_event', 'pay')).toBe(true);
    expect(stepNeedsReceipt('guess_cent', 'improve')).toBe(true);
    expect(stepNeedsReceipt('price_event', 'close')).toBe(false);
  });
  it('a final guess pool past pay_daa offers pay, and the body needs no receipt', () => {
    expect(availableSteps('guess_pips', pool, 613500000)).toContain('pay');
    expect(availableSteps('guess_pips', pool, 608688305)).not.toContain('pay');
    const b = eventStepBody('guess_pips', pool, 'pay');
    expect(b.receipt).toBeUndefined();
    expect(b.lock_time).toBe(608688306);
    expect(b.successor_value_sompi).toBe(2000000);
    expect(b.outputs).toHaveLength(1);
    expect(b.outputs[0].script_public_key_hex).toBe(`20${OWNER}ac`);
  });
  it('the page splits steps with stepNeedsReceipt, not a fixed list', () => {
    const src = readFileSync(new URL('../../components/GamePlay.jsx', import.meta.url), 'utf8');
    expect(src).toMatch(/stepNeedsReceipt\(kind, e\)/);
    expect(src).not.toMatch(/RECEIPT_STEPS/);
  });
});
