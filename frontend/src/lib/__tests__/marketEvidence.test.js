import { describe, expect, it } from 'vitest';
import { eventAllowsBuy, eventStatusLabel, readEventProjection } from '../eventLifecycle.js';
import { canOfferMarketRefund, marketCapabilities, marketIsListedEvent, marketLifecycleLabel } from '../marketOwnership.js';

const tx = 'a4'.repeat(32);
const recorded = {
  state: 'settled', settle_tx_id: tx, ticket_chain_status_verified: true,
  event: {
    event_lifecycle: 'settled', publication_section: 'history', ticket_chain_status: 'verified',
    settlement_state: 'settled_on_chain', attestor_status: 'pending', buy_actions_enabled: false,
  },
};

describe('Legacy market evidence', () => {
  it('distinguishes a finalized settlement from an unverified historical record', () => {
    expect(eventStatusLabel(readEventProjection(recorded))).toBe('Settled on-chain');
    expect(marketLifecycleLabel(recorded)).toBe('Settled on-chain');
    for (const change of [
      { settle_tx_id: 'a4' }, { settle_tx_id: '0'.repeat(64) }, { settle_tx_id: undefined },
      { ticket_chain_status_verified: false }, { attestor_status: 'invalid' },
      { event: { ...recorded.event, settlement_state: 'unverified' } },
    ]) {
      const current = { ...recorded, ...change };
      const projection = readEventProjection(current);
      expect(projection.publication_section).toBe('history');
      expect(projection.settlement_state).toBe('unverified');
      expect(eventStatusLabel(projection)).not.toBe('Settled on-chain');
      expect(marketLifecycleLabel(current)).not.toBe('Settled on-chain');
      expect(eventAllowsBuy(projection)).toBe(false);
    }
  });

  it('explicit closure and stale evidence override old funding flags and an active label', () => {
    const row = {
      state: 'joining', attestor_status: 'pending', admission_open: true, recovery_only: false,
      new_market_funding_enabled: true, settlement_broadcast_enabled: true,
      event: { event_lifecycle: 'open', publication_section: 'active', buy_actions_enabled: true },
    };
    expect(marketIsListedEvent(row)).toBe(true);
    for (const restriction of [
      { roster_funding_closed: true }, { capability_code: 'parimutuel_recovery_only' },
      { attestor_status: 'quarantined' }, { ticket_chain_status_verified: false },
    ]) {
      const current = { ...row, ...restriction };
      expect(eventAllowsBuy(readEventProjection(current))).toBe(false);
      expect(marketCapabilities(current)).toMatchObject({ fundingEnabled: false, settlementEnabled: false });
    }
  });

  it('keeps recovery accessible during quarantine and refuses stale or spent tickets', () => {
    const market = { id: 'm', attestor_status: 'quarantined', state: 'expired', roster_funding_closed: true,
      ticket_chain_status_verified: true, has_locked_tickets: true };
    const xonly = 'ab'.repeat(32);
    const bid = { market_id: 'm', workflow_state: 'locked', state: 'locked', chain_spent: false, xonly_hex: xonly };
    const eligible = (m, b) => canOfferMarketRefund(m, b, 'kaspa:fixture', xonly);
    expect(eligible(market, bid)).toBe(true);
    for (const change of [{ chain_spent: true }, { chain_spent: null }, { workflow_state: 'settled' }, { market_id: 'other' }]) {
      expect(eligible(market, { ...bid, ...change })).toBe(false);
    }
    for (const change of [{ event: { ticket_chain_status: 'unverified' } }, { has_locked_tickets: false }, { ticket_chain_status_error: 'node offline' }]) {
      expect(eligible({ ...market, ...change }, bid)).toBe(false);
    }
  });
});
