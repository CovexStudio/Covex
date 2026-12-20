import { describe, expect, it } from 'vitest';
import { verifiedMarketPools, marketLifecycle } from '../marketOwnership.js';

function locked(side = 0, index = 0, amount = 100000000) {
  return { side, state: 'locked', workflow_state: 'locked', chain_spent: false,
    deploy_outpoint_index: index, deploy_tx_id: '98'.repeat(32), stake_sompi: amount };
}
const market = { id: 'm', bids: [locked()], ticket_chain_status_verified: true, has_locked_tickets: true };

describe('verified ticket totals', () => {
  it('distinguishes an empty verified market from missing or stale evidence', () => {
    expect(verifiedMarketPools({ ...market, has_locked_tickets: false, bids: [] }))
      .toEqual({ yesN: 0, noN: 0, yes: 0n, no: 0n, total: 0n });
    for (const patch of [
      { bids: null }, { bids: [] }, { ticket_chain_status_verified: false },
      { ticket_chain_status_error: 'node' }, { event: { ticket_chain_status: 'unverified' } },
      { has_locked_tickets: false }, { bids: [locked(), locked(1)] },
      { bids: [locked(), { state: 'unverified' }] },
    ]) expect(verifiedMarketPools({ ...market, ...patch })).toBeNull();
  });
  it('counts exact outpoints even when a result has been quarantined', () => {
    const row = { ...market, attestor_status: 'quarantined', participants: { yes: [{ stake_sompi: 9999 }] },
      bids: [locked(0, 0, '9007199254740993'), locked(0, 1, '1'), locked(1, 2, 20),
        { state: 'intent', side: 0, stake_sompi: 100 },
        { ...locked(0, 3), state: 'spent', chain_spent: true },
        { state: 'settled', side: 1, stake_sompi: 200 }] };
    expect(verifiedMarketPools(row)).toEqual({ yesN: 2, noN: 1, yes: 9007199254740994n, no: 20n, total: 9007199254741014n });
  });
  it.each([
    { side: 2 }, { stake_sompi: 0 }, { stake_sompi: '-1' }, { stake_sompi: 2 ** 53 },
    { stake_sompi: '9223372036854775808' }, { stake_sompi: true }, { stake_sompi: '2e3' },
    { deploy_tx_id: '00'.repeat(32) }, { deploy_tx_id: 'bad' }, { deploy_outpoint_index: -1 },
    { deploy_outpoint_index: 2 ** 32 }, { deploy_outpoint_index: null }, { market_id: 'other' },
    { workflow_state: 'spent' }, { chain_spent: null }, { chain_spent: true },
  ])('does not present an exact total from an inconsistent row %j', patch => {
    expect(verifiedMarketPools({ ...market, bids: [{ ...locked(), ...patch }] })).toBeNull();
  });
  it('never promotes an invalid deadline or reported tip to an overdue state', () => {
    for (const value of ['2e4', 2 ** 53, true, '0x11']) {
      const row = { state: 'funded', attestor_status: 'pending', resolution_deadline_daa: 1, current_daa: value };
      expect(marketLifecycle(row)).toBe('awaiting_resolution');
      expect(marketLifecycle({ ...row, resolution_deadline_daa: value, current_daa: 30000 })).toBe('awaiting_resolution');
    }
  });
});
