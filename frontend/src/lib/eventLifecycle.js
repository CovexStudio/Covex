import { evidenceMismatch, hasSettlementReceipt, rosterIsClosed, UNVERIFIED_SETTLEMENT } from './marketEvidence.js';

const BARE_TX = (value) => String(value || '').split(':')[0].toLowerCase();

const LABELS = Object.freeze({
  open: 'Open for tickets',
  admission_paused: 'Ticket admission paused',
  attestor_unavailable: 'Attestor unavailable, tickets paused',
  recovery_only: 'View only, ticket funding paused',
  awaiting_resolution: 'Awaiting resolution',
  resolution_overdue: 'Resolution overdue',
  resolved: 'Resolved',
  resolved_unusable: 'Resolved without a usable result',
  resolved_recovery_only: 'Resolved, recovery or settlement needed',
  refund_path_retained: 'Refund path retained',
  closed_without_result: 'Closed without a usable result',
  attestation_quarantined: 'Quarantined',
  attestation_invalid: 'Attestation invalid',
  recovery_status_unverified: 'Ticket status unavailable',
  closed_unresolved: 'Closed, outcome unavailable',
  settled: 'Settled on-chain',
  dummy_deadline: 'Invalid dummy deadline',
  unavailable: 'Status unavailable',
});

export function unavailableEvent(eventId, reason) {
  return {
    event_id: eventId || '',
    market_id: null,
    funding_state: 'unverified',
    event_lifecycle: 'unavailable',
    attestor_status: 'unavailable',
    ticket_chain_status: 'unverified',
    recovery_available: false,
    settlement_state: 'unverified',
    publication_eligibility: 'unavailable',
    publication_section: 'unavailable',
    lifecycle_reason: reason || 'Canonical lifecycle could not be verified. Value-moving actions are disabled.',
    observed_daa: null,
    deadline_daa: null,
    deadline_kind: 'missing',
    buy_actions_enabled: false,
    label: LABELS.unavailable,
  };
}

export function readEventProjection(payload) {
  const event = payload?.event && typeof payload.event === 'object' ? payload.event : payload;
  if (!event || typeof event !== 'object') {
    return unavailableEvent('', 'Canonical lifecycle is missing.');
  }
  const lifecycle = String(event.event_lifecycle || event.lifecycle || '').trim();
  const section = String(event.publication_section || '').trim();
  if (!lifecycle || !section) {
    return unavailableEvent(event.event_id || payload?.id || '', 'Canonical lifecycle is incomplete.');
  }
  const conflict = evidenceMismatch(payload);
  const closed = rosterIsClosed(payload) || rosterIsClosed(event);
  const verified = event.ticket_chain_status === 'verified' && payload?.ticket_chain_status_verified !== false;
  const receipt = lifecycle === 'settled' && hasSettlementReceipt(payload);
  const settlement = receipt ? 'settled_on_chain'
    : lifecycle === 'settled' || event.settlement_state === 'settled_on_chain' ? 'unverified'
      : String(event.settlement_state || 'unverified');
  const label = conflict && conflict !== lifecycle ? LABELS[conflict]
    : lifecycle === 'settled' && !receipt ? UNVERIFIED_SETTLEMENT
      : LABELS[lifecycle] || LABELS.unavailable;
  const buy = !closed && !conflict && event.buy_actions_enabled === true
    && lifecycle === 'open'
    && section === 'active';
  return {
    event_id: String(event.event_id || payload?.event_id || payload?.id || ''),
    market_id: event.market_id || payload?.id || null,
    funding_state: verified ? String(event.funding_state || 'unverified') : 'unverified',
    event_lifecycle: lifecycle,
    attestor_status: String(event.attestor_status || payload?.attestor_status || 'unavailable'),
    ticket_chain_status: verified ? 'verified' : 'unverified',
    recovery_available: verified && event.recovery_available === true,
    settlement_state: settlement,
    publication_eligibility: String(event.publication_eligibility || 'unavailable'),
    publication_section: section,
    lifecycle_reason: String(event.lifecycle_reason || ''),
    observed_daa: event.observed_daa ?? payload?.resolution_observed_daa ?? null,
    deadline_daa: event.deadline_daa ?? payload?.resolution_deadline_daa ?? null,
    deadline_kind: String(event.deadline_kind || 'unverified'),
    buy_actions_enabled: buy,
    label,
  };
}

export function eventStatusLabel(projection) {
  if (!projection) return LABELS.unavailable;
  if (projection.event_lifecycle === 'open' && projection.buy_actions_enabled !== true) {
    return 'New tickets stay closed';
  }
  return projection.label || LABELS[projection.event_lifecycle] || LABELS.unavailable;
}

export function eventAllowsBuy(projection) {
  return projection?.buy_actions_enabled === true
    && projection.event_lifecycle === 'open'
    && projection.publication_section === 'active';
}

export function eventAllowsFeaturedRail(projection) {
  return projection?.publication_section === 'active'
    && eventAllowsBuy(projection);
}

export function buildReviewedEventIndex(apiEvents) {
  const byEventId = new Map();
  const byMarketId = new Map();
  const byCovenant = new Map();
  const rows = Array.isArray(apiEvents) ? apiEvents : [];
  for (const row of rows) {
    const projection = readEventProjection(row);
    if (projection.event_id) byEventId.set(projection.event_id, { row, projection });
    if (projection.market_id) byMarketId.set(String(projection.market_id), { row, projection });
    const txids = row?.covenant_tx_ids;
    if (Array.isArray(txids)) {
      for (const txid of txids) {
        const bare = BARE_TX(txid);
        if (bare) byCovenant.set(bare, { row, projection });
      }
    }
  }
  // Studio rows are the only source. A file shipped inside a commit must not
  // invent an event or move one between sections.
  return { byEventId, byMarketId, byCovenant, verified: rows.length > 0 };
}

export function eventForCovenant(covenant, index) {
  if (!index) return unavailableEvent('', 'Event index is unavailable.');
  const explicit = covenant?.event_id || covenant?.event?.event_id
    || covenant?.custom_ui_config?.market_id
    || covenant?.custom_ui_config?.marketId;
  if (explicit && index.byEventId.has(String(explicit))) {
    return index.byEventId.get(String(explicit)).projection;
  }
  if (explicit && index.byMarketId.has(String(explicit))) {
    return index.byMarketId.get(String(explicit)).projection;
  }
  const tx = BARE_TX(covenant?.tx_id);
  if (tx && index.byCovenant.has(tx)) return index.byCovenant.get(tx).projection;
  return null;
}

export function covenantIsEventPublication(covenant, config, index) {
  if (eventForCovenant(covenant, index)) return true;
  if (config?.marketId || config?.market_id || config?.theme?.market?.market_id) return true;
  return false;
}

// An empty balance is a chain check that found nothing. That is not a market
// settlement. A recorded spend says Spent. Anything else empty says No balance.
export function balanceStatusLabel(covenant, fundState) {
  if (fundState === 'funded') return 'Active';
  if (fundState === 'empty') return covenant?.spent_tx_id ? 'Spent' : 'No balance';
  return 'Unverified';
}

export function pageStatusForRecord(covenant, fundState, index) {
  const projection = eventForCovenant(covenant, index);
  if (projection) return eventStatusLabel(projection);
  return balanceStatusLabel(covenant, fundState);
}

const CLOCK_FOLLOWS_SERVER = new Set([
  'settled',
  'attestation_quarantined',
  'attestation_invalid',
  'resolved',
  'resolved_unusable',
  'resolved_recovery_only',
  'closed_without_result',
  'closed_unresolved',
  'refund_path_retained',
]);

// Once the server has a terminal lifecycle, a countdown must not keep a creator
// sentence that still says the result is being waited on.
export function countdownAfterClose(lifecycle) {
  const key = String(lifecycle || '');
  if (!CLOCK_FOLLOWS_SERVER.has(key)) return '';
  return LABELS[key] || '';
}

export function overlayStatusOnStudioLive(live, projection) {
  const canonical = projection?.event_lifecycle
    ? projection
    : readEventProjection(projection);
  const status = eventStatusLabel(canonical) || 'Status unavailable';
  return {
    ...(live && typeof live === 'object' ? live : {}),
    status,
    event_lifecycle: canonical.event_lifecycle || 'unavailable',
    publication_section: canonical.publication_section || 'unavailable',
    buy_actions_enabled: eventAllowsBuy(canonical),
  };
}
