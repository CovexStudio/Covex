import { describe, expect, it } from 'vitest';
import { prepareSpendBranch, spendNeedsPreimage } from './opcodeSpend.js';

describe('prepareSpendBranch', () => {
  it('maps hosted-site button actions onto prepare-spend branches', () => {
    expect(prepareSpendBranch('singlesig', 'spend')).toBeUndefined();
    expect(prepareSpendBranch('timelock:554324224', 'spend')).toBeUndefined();
    expect(prepareSpendBranch('rcsv:120', 'spend')).toBeUndefined();
    expect(prepareSpendBranch('hashlock', 'reveal')).toBeUndefined();
    expect(prepareSpendBranch('htlc:1', 'claim')).toBe('claim');
    expect(prepareSpendBranch('htlc:1', 'refund')).toBe('refund');
    expect(prepareSpendBranch('channel:1', 'cooperative_close')).toBe('close');
    expect(prepareSpendBranch('deadman:1', 'owner')).toBe('owner');
    expect(prepareSpendBranch('deadman:1', 'heir')).toBe('heir');
    expect(prepareSpendBranch('timedecay:2:2:1:1', 'now')).toBe('now');
    expect(prepareSpendBranch('timedecay:2:2:1:1', 'after')).toBe('after');
    expect(prepareSpendBranch('timedecay:2:2:1:1', 'spend')).toBeUndefined();
    expect(prepareSpendBranch('binary_oracle_select:120', 'outcome_a')).toBe('reveal_a');
    expect(prepareSpendBranch('binary_oracle_select:120', 'outcome_b')).toBe('reveal_b');
    expect(prepareSpendBranch('binary_oracle_select:120', 'refund')).toBe('refund');
  });

  it('asks for a preimage only on the arms that check a secret', () => {
    expect(spendNeedsPreimage('hashlock', '')).toBe(true);
    expect(spendNeedsPreimage('htlc:1', 'claim')).toBe(true);
    expect(spendNeedsPreimage('htlc:1', 'refund')).toBe(false);
    expect(spendNeedsPreimage('binary_oracle_select:120', 'reveal_a')).toBe(true);
    expect(spendNeedsPreimage('binary_oracle_select:120', 'reveal_b')).toBe(true);
    expect(spendNeedsPreimage('binary_oracle_select:120', 'refund')).toBe(false);
    expect(spendNeedsPreimage('singlesig', '')).toBe(false);
  });
});
