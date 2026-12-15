import { describe, expect, it } from 'vitest';
import {
  buildReviewedEventIndex,
  covenantIsEventPublication,
  eventAllowsBuy,
  eventForCovenant,
  eventStatusLabel,
  overlayStatusOnStudioLive,
  balanceStatusLabel,
  pageStatusForRecord,
  readEventProjection,
  unavailableEvent,
} from '../eventLifecycle.js';

const ether = {
  tx_id: '09bc6331634aeebbd86c810da8482735c87adfdeb992eeaec84fb250bc7e6c9f:0',
  covenant_type: 'p2sh-binary_oracle_select',
  has_custom_ui: true,
  funding_state: 'funded',
  current_balance_kas: 1,
};
const ath = {
  tx_id: 'b296139e539a298736131ca983470af44fdaca5c2af4a43e71eb203d67058237',
  covenant_type: 'p2sh-commitment',
  has_custom_ui: true,
  funding_state: 'funded',
  current_balance_kas: 2,
};
const fomc = {
  tx_id: '1c4e1c3f7a5c673d98e6b13fb7616f17da2cb08b44458c2f75e340041e54b929',
  covenant_type: 'p2sh-commitment',
  has_custom_ui: true,
  funding_state: 'empty',
  current_balance_kas: 0,
};

function indexFromIncidents() {
  return buildReviewedEventIndex([
    {
      covenant_tx_ids: ['09bc6331634aeebbd86c810da8482735c87adfdeb992eeaec84fb250bc7e6c9f'],
      event: {
        event_id: '09bc6331-634a-4ebb-886c-810da8482735',
        market_id: null,
        event_lifecycle: 'resolved_recovery_only',
        publication_section: 'recovery_or_settlement',
        publication_eligibility: 'hidden',
        buy_actions_enabled: false,
        funding_state: 'funded',
        attestor_status: 'pending',
        ticket_chain_status: 'verified',
        settlement_state: 'not_settleable',
        deadline_kind: 'catalog_sentinel',
      },
    },
    {
      covenant_tx_ids: ['b296139e539a298736131ca983470af44fdaca5c2af4a43e71eb203d67058237'],
      event: {
        event_id: 'kaspa-ath-2026',
        market_id: 'kaspa-ath-2026',
        event_lifecycle: 'awaiting_resolution',
        publication_section: 'awaiting_resolution',
        publication_eligibility: 'hidden',
        buy_actions_enabled: false,
        funding_state: 'funded',
        attestor_status: 'pending',
        ticket_chain_status: 'verified',
        settlement_state: 'not_settleable',
        deadline_kind: 'future_daa',
      },
    },
    {
      covenant_tx_ids: ['1c4e1c3f7a5c673d98e6b13fb7616f17da2cb08b44458c2f75e340041e54b929'],
      event: {
        event_id: 'bitcoin-fomc',
        market_id: 'bitcoin-fomc',
        event_lifecycle: 'settled',
        publication_section: 'history',
        publication_eligibility: 'audit_only',
        buy_actions_enabled: false,
        funding_state: 'empty',
        attestor_status: 'pending',
        ticket_chain_status: 'verified',
        settlement_state: 'settled_on_chain',
        deadline_kind: 'past_daa',
      },
    },
    {
      id: '389ef399-6078-4b58-8bb3-d1640bb905d9',
      event: {
        event_id: '389ef399-6078-4b58-8bb3-d1640bb905d9',
        market_id: '389ef399-6078-4b58-8bb3-d1640bb905d9',
        event_lifecycle: 'settled',
        publication_section: 'history',
        publication_eligibility: 'audit_only',
        buy_actions_enabled: false,
        funding_state: 'empty',
        settlement_state: 'settled_on_chain',
        attestor_status: 'pending',
        ticket_chain_status: 'verified',
        deadline_kind: 'missing',
      },
      settle_tx_id: 'c78e3f3b2092647740768d2f5c211b7ec223adc97d7e94af7ecf833658de848c',
    },
    {
      id: 'ca156dee-7be2-4804-90f7-0a12a15b028b',
      event: {
        event_id: 'ca156dee-7be2-4804-90f7-0a12a15b028b',
        market_id: 'ca156dee-7be2-4804-90f7-0a12a15b028b',
        event_lifecycle: 'attestation_quarantined',
        publication_section: 'quarantined',
        publication_eligibility: 'hidden',
        buy_actions_enabled: false,
        funding_state: 'empty',
        attestor_status: 'quarantined',
        ticket_chain_status: 'verified',
        deadline_kind: 'past_daa',
      },
      outcome_resolved_at: null,
    },
    {
      id: '60ff025d-7039-48d1-b2b4-1cf55b92c6ac',
      event: {
        event_id: '60ff025d-7039-48d1-b2b4-1cf55b92c6ac',
        market_id: '60ff025d-7039-48d1-b2b4-1cf55b92c6ac',
        event_lifecycle: 'attestation_quarantined',
        publication_section: 'quarantined',
        publication_eligibility: 'hidden',
        buy_actions_enabled: false,
        funding_state: 'empty',
        attestor_status: 'quarantined',
        ticket_chain_status: 'verified',
        deadline_kind: 'past_daa',
      },
      covenant_tx_ids: ['a6db3549540085d8252efbe3ab81027165f747e212c3a2ba3bc608928b45e258'],
      outcome_resolved_at: null,
    },
  ]);
}

describe('canonical event lifecycle incidents', () => {
  it('never labels Ether 2500 ACTIVE or buyable despite remaining KAS', () => {
    const index = indexFromIncidents();
    const projection = eventForCovenant(ether, index);
    expect(projection.event_lifecycle).toBe('resolved_recovery_only');
    expect(projection.publication_section).toBe('recovery_or_settlement');
    expect(eventAllowsBuy(projection)).toBe(false);
    expect(eventStatusLabel(projection)).not.toMatch(/active/i);
    expect(eventStatusLabel(projection)).not.toBe('Open for tickets');
  });

  it('keeps Kaspa ATH 2026 off the active rail', () => {
    const projection = eventForCovenant(ath, indexFromIncidents());
    expect(projection.publication_section).toBe('awaiting_resolution');
    expect(eventAllowsBuy(projection)).toBe(false);
    expect(projection.event_lifecycle).not.toBe('open');
  });

  it('places Bitcoin FOMC in settled history', () => {
    const projection = eventForCovenant(fomc, indexFromIncidents());
    expect(projection.publication_section).toBe('history');
    expect(eventAllowsBuy(projection)).toBe(false);
  });

  it('keeps Bitcoin 80k and Kaspa 4 cents quarantined without an outcome timestamp', () => {
    const index = indexFromIncidents();
    const btc = eventForCovenant({
      tx_id: 'a6db3549540085d8252efbe3ab81027165f747e212c3a2ba3bc608928b45e258:0',
      covenant_type: 'p2sh-binary_oracle_select',
      has_custom_ui: true,
    }, index);
    const kas = index.byMarketId.get('60ff025d-7039-48d1-b2b4-1cf55b92c6ac').projection;
    expect(btc.event_lifecycle).toBe('attestation_quarantined');
    expect(kas.event_lifecycle).toBe('attestation_quarantined');
    expect(eventAllowsBuy(btc)).toBe(false);
    expect(eventAllowsBuy(kas)).toBe(false);
  });

  it('treats a settled event with settle_tx_id as history', () => {
    const settled = indexFromIncidents().byMarketId.get('389ef399-6078-4b58-8bb3-d1640bb905d9').projection;
    expect(settled.event_lifecycle).toBe('settled');
    expect(settled.publication_section).toBe('history');
    expect(eventAllowsBuy(settled)).toBe(false);
  });

  it('keeps a joining event listed and closes the ticket label when buy is off', () => {
    const projection = readEventProjection({
      event_id: '11111111-1111-4111-8111-111111111111',
      event_lifecycle: 'open',
      publication_section: 'active',
      buy_actions_enabled: false,
    });
    expect(projection.event_lifecycle).toBe('open');
    expect(projection.publication_section).toBe('active');
    expect(projection.buy_actions_enabled).toBe(false);
    expect(eventAllowsBuy(projection)).toBe(false);
    expect(eventStatusLabel(projection)).toBe('New tickets stay closed');
    const open = readEventProjection({
      event_id: '11111111-1111-4111-8111-111111111111',
      event_lifecycle: 'open',
      publication_section: 'active',
      buy_actions_enabled: true,
    });
    expect(eventStatusLabel(open)).toBe('Open for tickets');
    expect(eventAllowsBuy(open)).toBe(true);
  });

  it('fail-closes on missing or malformed lifecycle', () => {
    expect(readEventProjection(null).event_lifecycle).toBe('unavailable');
    expect(readEventProjection({ event_lifecycle: 'open' }).event_lifecycle).toBe('unavailable');
    expect(eventAllowsBuy(unavailableEvent('x', 'outage'))).toBe(false);
    expect(eventStatusLabel(unavailableEvent('x', 'outage'))).toBe('Status unavailable');
  });

  it('does not require a market_id for reviewed legacy events', () => {
    const projection = eventForCovenant(ether, indexFromIncidents());
    expect(projection.market_id == null || projection.market_id === '').toBe(true);
    expect(projection.event_id).toBe('09bc6331-634a-4ebb-886c-810da8482735');
  });

  it('proves resolved, settled, and quarantined events cannot display ACTIVE or a buy action', () => {
    const index = indexFromIncidents();
    const rows = [
      eventForCovenant(ether, index),
      eventForCovenant(fomc, index),
      eventForCovenant({
        tx_id: 'a6db3549540085d8252efbe3ab81027165f747e212c3a2ba3bc608928b45e258',
        has_custom_ui: true,
        covenant_type: 'p2sh-binary_oracle_select',
      }, index),
    ];
    for (const projection of rows) {
      expect(eventAllowsBuy(projection)).toBe(false);
      expect(projection.event_lifecycle).not.toBe('open');
      expect(projection.publication_section).not.toBe('active');
      expect(eventStatusLabel(projection).toUpperCase()).not.toBe('ACTIVE');
    }
  });

  it('overlays canonical status onto Studio live data', () => {
    const live = overlayStatusOnStudioLive({ status: 'ACTIVE', name: 'Ether 2500' }, eventForCovenant(ether, indexFromIncidents()));
    expect(live.status).not.toBe('ACTIVE');
    expect(live.buy_actions_enabled).toBe(false);
  });

  it('does not label Ether 2500 Active from a funded balance', () => {
    const index = indexFromIncidents();
    expect(pageStatusForRecord(ether, 'funded', index)).toBe('Resolved, recovery or settlement needed');
    expect(pageStatusForRecord({ tx_id: 'abc', has_custom_ui: false }, 'funded', index)).toBe('Active');
  });

  it('does not call an empty balance a settlement', () => {
    const index = buildReviewedEventIndex([]);
    expect(pageStatusForRecord({ tx_id: 'abc' }, 'empty', index)).toBe('No balance');
    expect(pageStatusForRecord({ tx_id: 'abc', spent_tx_id: 'def' }, 'empty', index)).toBe('Spent');
    expect(balanceStatusLabel({ funding_state: 'funded' }, 'funded')).toBe('Active');
    expect(pageStatusForRecord({ tx_id: 'abc' }, 'unverified', index)).toBe('Unverified');
  });

  it('does not invent an event from a file shipped in a commit', () => {
    expect(eventForCovenant(ether, buildReviewedEventIndex([]))).toBeNull();
    expect(eventForCovenant(ath, buildReviewedEventIndex([]))).toBeNull();
    expect(pageStatusForRecord(ether, 'funded', buildReviewedEventIndex([]))).toBe('Active');
  });

  it('recognises event publications without using display-name matching', () => {
    expect(covenantIsEventPublication(ether, null, indexFromIncidents())).toBe(true);
    expect(covenantIsEventPublication({
      covenant_type: 'p2sh-singlesig',
      has_custom_ui: false,
    }, null, indexFromIncidents())).toBe(false);
    expect(covenantIsEventPublication({
      tx_id: '41e94b872c9bab17aadc4f2c9abba248f123709144902c5c1da05014ab811737:0',
      covenant_type: 'p2sh-binary_oracle_select',
      has_custom_ui: true,
    }, { name: 'The Night Reveal', surface: 'puck' }, buildReviewedEventIndex([]))).toBe(false);
  });
});
