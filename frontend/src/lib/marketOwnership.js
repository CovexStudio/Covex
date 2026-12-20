import { safeUint, uint64 } from './exactUint.js';
import { evidenceMismatch, hasSettlementReceipt, rosterIsClosed, UNVERIFIED_SETTLEMENT } from './marketEvidence.js';
import { apiUrl } from './apiBase.js';
import { blake2b } from '@noble/hashes/blake2b';

const REQUEST_ID = /^[0-9a-f]{64}$/;
const MARKET_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const XONLY = /^[0-9a-f]{64}$/;
const MAX_MARKET_ROSTER = 8;

const hex = (bytes) => Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');

/** Missing or contradictory capability data always disables value-moving market actions. */
export function marketCapabilities(payload) {
  const recoveryOnly = payload?.recovery_only !== false || rosterIsClosed(payload)
    || rosterIsClosed(payload?.event) || !!evidenceMismatch(payload);
  return {
    fundingEnabled: !recoveryOnly && payload?.new_market_funding_enabled === true,
    settlementEnabled: !recoveryOnly && payload?.settlement_broadcast_enabled === true,
    recoveryOnly,
    reason: String(payload?.capability_reason || ''),
  };
}

export function marketHasLockedTickets(market) {
  if (typeof market?.has_locked_tickets === 'boolean') return market.has_locked_tickets;
  const participants = market?.participants;
  if (Array.isArray(participants)) return participants.length > 0;
  if (!participants || typeof participants !== 'object') return false;
  return ['yes', 'no'].some((side) => Array.isArray(participants[side]) && participants[side].length > 0);
}

const HIDDEN_PUBLICATION_LIFECYCLES = new Set([
  'attestation_quarantined',
  'attestation_invalid',
  'closed_unresolved',
  'closed_without_result',
  'recovery_only',
  'recovery_status_unverified',
  'resolution_overdue',
  'resolved_unusable',
]);

const LEGACY_RESOLVED_SUFFIX = /\s*\(resolved\)\s*$/i;

/**
 * Legacy Studio event pages predate a structured market id. Their only stable
 * join is the exact public display name with one historical lifecycle suffix.
 * Keep this deliberately narrow: punctuation and wording remain significant.
 */
export function canonicalMarketPublicationName(value) {
  return String(value || '')
    .normalize('NFKC')
    .replace(LEGACY_RESOLVED_SUFFIX, '')
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase();
}

/** A terminal event with no buyer funds or usable result has no catalogue card. */
export function marketHidesPublishedShell(market) {
  if (!market || marketHasLockedTickets(market)) return false;
  if (String(market.settle_tx_id || '').trim()) return false;
  if (String(market.outcome_resolved_at || '').trim()) return false;
  return HIDDEN_PUBLICATION_LIFECYCLES.has(marketLifecycle(market));
}

/** Build the verified, one-way deny index used by Explorer publication surfaces. */
export function buildHiddenMarketPublicationIndex(rows) {
  const marketIds = new Set();
  const displayNames = new Set();
  for (const market of Array.isArray(rows) ? rows : []) {
    if (!marketHidesPublishedShell(market)) continue;
    const id = String(market.id || '').trim().toLowerCase();
    const name = canonicalMarketPublicationName(market.display_name);
    if (id) marketIds.add(id);
    if (name) displayNames.add(name);
  }
  return { marketIds, displayNames };
}

function configuredMarketId(config) {
  const id = config?.marketId
    || config?.market_id
    || config?.theme?.market?.market_id
    || config?.theme?.market?.marketId;
  return String(id || '').trim().toLowerCase();
}

function isLegacyOraclePublication(covenant, config) {
  const type = String(covenant?.covenant_type || '').trim().toLowerCase();
  const mode = String(config?.resolutionMode || config?.resolution_mode || '').trim().toLowerCase();
  return type.includes('binary_oracle_select')
    && mode === 'oracle'
    && LEGACY_RESOLVED_SUFFIX.test(String(config?.name || ''));
}

/**
 * Decide whether a covenant may enter public discovery surfaces.
 *
 * Direct covenant and market routes do not call this function. A structured
 * market id wins. The name fallback is restricted to old oracle publications
 * explicitly labelled "(resolved)", so an unrelated page with the same title
 * cannot be suppressed. Event publications wait for both verified market data
 * and their Studio config, which prevents a stale card flashing during startup
 * or an API outage.
 */
export function isPublishedCovenantCatalogueEligible(
  covenant,
  config,
  hiddenIndex,
  marketCatalogueVerified,
) {
  const explicitMarketId = configuredMarketId(config);
  const publicationNeedsMarketCheck = !!explicitMarketId || isLegacyOraclePublication(covenant, config);

  if (!publicationNeedsMarketCheck) return true;
  if (marketCatalogueVerified !== true || !config) return false;

  if (explicitMarketId) {
    return !hiddenIndex?.marketIds?.has(explicitMarketId);
  }
  const name = canonicalMarketPublicationName(config.name);
  return !name || !hiddenIndex?.displayNames?.has(name);
}

const MARKET_LIFECYCLE_LABELS = Object.freeze({
  open: 'Open for tickets',
  admission_paused: 'Ticket admission paused',
  attestor_unavailable: 'Attestor unavailable, tickets paused',
  recovery_only: 'View only, ticket funding paused',
  awaiting_resolution: 'Awaiting resolution',
  resolution_overdue: 'Resolution overdue',
  resolved: 'Resolved',
  resolved_unusable: 'Resolved without a usable result',
  resolved_recovery_only: 'Resolved, recovery only',
  refund_path_retained: 'Refund path retained',
  closed_without_result: 'Closed without a usable result',
  attestation_quarantined: 'Attestation quarantined',
  attestation_invalid: 'Attestation invalid',
  recovery_status_unverified: 'Ticket status unavailable',
  closed_unresolved: 'Closed, outcome unavailable',
  settled: 'Settled on-chain',
  unavailable: 'Status unavailable',
});

export function marketLifecycle(market) {
  const conflict = evidenceMismatch(market);
  if (conflict) return conflict;
  const supplied = String(market?.lifecycle || '').trim();
  // Recompute an alleged open state from the value-moving gates below. A stale or contradictory
  // API response must never make a disabled mainnet action look available.
  if (supplied !== 'open' && Object.prototype.hasOwnProperty.call(MARKET_LIFECYCLE_LABELS, supplied)) return supplied;
  const state = String(market?.state || '').trim();
  const attestor = String(market?.attestor_status || '').trim();
  const hasTickets = marketHasLockedTickets(market);
  const capabilities = marketCapabilities(market);
  if (state === 'settled') return 'settled';
  if (attestor === 'quarantined') return 'attestation_quarantined';
  if (attestor === 'invalid') return 'attestation_invalid';
  const deadline = safeUint(market?.resolution_deadline_daa);
  const observedTips = [market?.resolution_observed_daa, market?.current_daa, market?.attestor_observed_tip_daa]
    .map(safeUint)
    .filter((value) => value !== null);
  const current = observedTips.length > 0 ? Math.max(...observedTips) : Number.NaN;
  const overdue = deadline !== null
    && Number.isSafeInteger(current) && current >= deadline
    && market?.attestor_waiting_for_deadline !== true;
  if (overdue && (attestor === 'pending' || attestor === 'unavailable')) return 'resolution_overdue';
  if (state === 'joining') {
    if (!capabilities.fundingEnabled) return 'recovery_only';
    if (market?.admission_open === false) return 'admission_paused';
    if (attestor !== 'pending') return 'attestor_unavailable';
    return 'open';
  }
  if (state === 'frozen' || state === 'funded') return 'awaiting_resolution';
  if (state === 'expired') {
    if (attestor === 'usable') return hasTickets ? 'resolved_recovery_only' : 'resolved';
    if (attestor === 'closed_unusable') {
      return hasTickets ? 'refund_path_retained' : 'closed_without_result';
    }
    return 'closed_unresolved';
  }
  return 'unavailable';
}

export function marketLifecycleLabel(market) {
  const lifecycle = marketLifecycle(market);
  if (lifecycle === 'settled' && !hasSettlementReceipt(market)) return UNVERIFIED_SETTLEMENT;
  return MARKET_LIFECYCLE_LABELS[lifecycle] || MARKET_LIFECYCLE_LABELS.unavailable;
}

export function marketIsOpenForCatalogue(market) {
  return marketLifecycle(market) === 'open'
    && marketCapabilities(market).fundingEnabled
    && market?.admission_open !== false;
}

/** Open seats and funded seats still waiting on the attestor belong on Explore. */
export function marketIsListedEvent(market) {
  const lifecycle = marketLifecycle(market);
  return lifecycle === 'open' || lifecycle === 'awaiting_resolution';
}

/** Count only checked, still-unspent ticket outpoints. The frozen roster
 * includes intents and spent tickets. It cannot supply a current balance. */
export function verifiedMarketPools(market) {
  if (!Array.isArray(market?.bids) || market.ticket_chain_status_verified !== true ||
      market.event?.ticket_chain_status === 'unverified' || market.ticket_chain_status_error) return null;
  const seen = new Set();
  const totals = [0n, 0n];
  const counts = [0, 0];
  for (const bid of market.bids) {
    if (!bid || bid.state === 'unverified' || (bid.market_id && bid.market_id !== market.id)) return null;
    if (bid.state !== 'locked') {
      if (bid.workflow_state === 'locked' && !(bid.state === 'spent' && bid.chain_spent === true)) return null;
      if (!['intent', 'pruned', 'rejected', 'settled', 'refunded', 'spent', 'cancelled'].includes(bid.state)) return null;
      continue;
    }
    const tx = String(bid.deploy_tx_id || '').toLowerCase();
    const index = safeUint(bid.deploy_outpoint_index);
    const value = uint64(bid.stake_sompi);
    const id = tx + ':' + index;
    if (bid.workflow_state !== 'locked' || bid.chain_spent !== false || ![0, 1].includes(bid.side) ||
        !XONLY.test(tx) || /^0+$/.test(tx) || index === null || index > 0xffffffff || seen.has(id) ||
        !value || value > 0x7fffffffffffffffn) return null;
    seen.add(id);
    totals[bid.side] += value;
    counts[bid.side]++;
  }
  const total = uint64(totals[0] + totals[1]);
  if (total === null || market.has_locked_tickets !== (seen.size > 0)) return null;
  return { yes: totals[0], no: totals[1], yesN: counts[0], noN: counts[1], total };
}

/** A refund control is shown only after a fresh mainnet outpoint check and exact wallet match. */
export function canOfferMarketRefund(market, bid, address, xonly) {
  if (market?.ticket_chain_status_verified !== true || market?.event?.ticket_chain_status === 'unverified'
    || market?.has_locked_tickets === false || market?.ticket_chain_status_error) return false;
  if (bid?.chain_spent !== undefined && bid.chain_spent !== false) return false;
  if (bid?.workflow_state !== undefined && bid.workflow_state !== 'locked') return false;
  if (bid?.market_id && bid.market_id !== market?.id) return false;
  if (!['frozen', 'funded', 'expired'].includes(String(market?.state || ''))) return false;
  if (bid?.state !== 'locked' || !address || !xonly || !bid?.xonly_hex) return false;
  const key = String(xonly).toLowerCase();
  return XONLY.test(key) && String(bid.xonly_hex).toLowerCase() === key;
}

/**
 * Keep expired, ticketless event shells out of the market catalogue. They have
 * nothing to settle or refund and were the reason old Sep 18 countdown cards
 * kept looking active. Settled markets and expired markets with real tickets
 * remain available as an explicit history/recovery surface.
 */
export function splitMarketListRows(rows) {
  const active = [];
  const closed = [];
  for (const market of Array.isArray(rows) ? rows : []) {
    const lifecycle = marketLifecycle(market);
    if (lifecycle === 'open' || lifecycle === 'admission_paused'
      || lifecycle === 'attestor_unavailable' || lifecycle === 'awaiting_resolution') {
      active.push(market);
    } else if (lifecycle === 'settled' || lifecycle === 'recovery_status_unverified') {
      closed.push(market);
    } else if (lifecycle !== 'unavailable') {
      if (marketHasLockedTickets(market)) closed.push(market);
    } else {
      closed.push(market);
    }
  }
  return { active, closed };
}

function canonicalMarketId(value) {
  const id = String(value || '').trim().toLowerCase();
  if (!MARKET_ID.test(id)) throw new Error('This market id is invalid.');
  return id;
}

function canonicalXonly(value) {
  const xonly = String(value || '').trim().replace(/^0x/i, '').toLowerCase();
  if (!XONLY.test(xonly)) throw new Error('The connected wallet did not provide a valid ticket key.');
  return xonly;
}

function sameAddress(left, right) {
  return String(left || '').trim().toLowerCase() === String(right || '').trim().toLowerCase();
}

export function marketStakeSompi(value) {
  const input = String(value ?? '').trim();
  if (!/^(?:\d+)(?:\.\d{1,8})?$/.test(input)) {
    throw new Error('Enter a KAS amount with no more than 8 decimal places.');
  }
  const [whole, fraction = ''] = input.split('.');
  const sompi = BigInt(whole) * 100000000n + BigInt(fraction.padEnd(8, '0'));
  if (sompi < 50000000n) throw new Error('Each ticket must be at least 0.5 KAS.');
  if (sompi > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('This ticket amount is too large for the browser to verify safely.');
  return Number(sompi);
}

export function canonicalMarketRoster(bidIds) {
  if (!Array.isArray(bidIds) || bidIds.length === 0) {
    throw new Error('Select at least one ticket before freezing.');
  }
  if (bidIds.length > MAX_MARKET_ROSTER) {
    throw new Error(`A frozen roster can contain at most ${MAX_MARKET_ROSTER} tickets.`);
  }
  const canonical = bidIds.map((value) => String(value || '').trim()).sort();
  if (canonical.some((id) => !id || id.length > 128 || id.includes(','))) {
    throw new Error('The selected ticket list is invalid.');
  }
  if (canonical.some((id, index) => index > 0 && id === canonical[index - 1])) {
    throw new Error('The selected ticket list contains a duplicate.');
  }
  return canonical;
}

export function marketRosterHash(bidIds) {
  const canonical = canonicalMarketRoster(bidIds);
  return hex(blake2b(new TextEncoder().encode(canonical.join('\n')), { dkLen: 32 }));
}

/** Extract the exact covenant output returned by the signed-deploy endpoint. */
export function marketDeployOutpointIndex(submission) {
  const txId = String(submission?.deploy_tx_id || '').trim().toLowerCase();
  const outpoint = String(submission?.outpoint || '').trim().toLowerCase();
  if (!REQUEST_ID.test(txId) || !outpoint.startsWith(`${txId}:`)) {
    throw new Error('Deploy succeeded, but its exact covenant outpoint was not returned. Keep the transaction id and retry recovery.');
  }
  const indexText = outpoint.slice(txId.length + 1);
  if (!/^\d+$/.test(indexText)) {
    throw new Error('Deploy succeeded, but its exact covenant outpoint was not returned. Keep the transaction id and retry recovery.');
  }
  const index = Number(indexText);
  if (!Number.isSafeInteger(index) || index < 0 || index > 0xffffffff) {
    throw new Error('Deploy succeeded, but its exact covenant outpoint was not returned. Keep the transaction id and retry recovery.');
  }
  return index;
}

/**
 * Ask the named attestor which wallet owns a booking, then sign only the exact
 * Covex market-creation challenge for that booking. The server supplies the
 * immutable question and fixed fee; the browser never accepts creator HTML or
 * caller-authored market terms on this path.
 */
export async function signMarketCreation(requestId, address, signMessage) {
  const normalizedId = String(requestId || '').trim().toLowerCase();
  if (!REQUEST_ID.test(normalizedId)) {
    throw new Error('Enter the 64-character request id from your attestor booking.');
  }
  if (!address) throw new Error('Connect the wallet that booked this attestor request.');
  if (typeof signMessage !== 'function') throw new Error('This wallet cannot sign messages.');

  const response = await fetch(apiUrl(`/markets/create-challenge/${encodeURIComponent(normalizedId)}`));
  const challenge = await response.json().catch(() => ({}));
  if (!response.ok || !challenge.ok) {
    throw new Error(challenge.error || 'The attestor booking could not be verified.');
  }

  const nonce = String(challenge.nonce || '');
  const expectedMessage = `covex-market-create:${normalizedId}:${nonce}`;
  const owner = challenge.owner_address == null ? '' : String(challenge.owner_address).trim();
  const unbound = owner === '';
  if (
    !nonce
    || challenge.request_id !== normalizedId
    || challenge.message !== expectedMessage
    || (!unbound && owner !== address)
  ) {
    throw new Error('The market challenge does not match this booking and wallet. Nothing was signed.');
  }

  const signature = await signMessage(expectedMessage);
  if (!signature) throw new Error('Wallet did not return a signature.');
  return {
    request_id: normalizedId,
    signer_address: unbound ? String(address) : owner,
    signature,
    nonce,
    question: String(challenge.question || ''),
  };
}

/** Sign a ticket intent bound to its market, side, exact stake and refund key. */
export async function signMarketJoin(marketId, side, stakeSompi, xonlyHex, address, signMessage) {
  const id = canonicalMarketId(marketId);
  const canonicalSide = Number(side);
  if (canonicalSide !== 0 && canonicalSide !== 1) throw new Error('Choose YES or NO.');
  if (!Number.isSafeInteger(stakeSompi) || stakeSompi < 50000000) {
    throw new Error('Each ticket must be at least 0.5 KAS.');
  }
  const xonly = canonicalXonly(xonlyHex);
  if (!address) throw new Error('Connect the wallet that will own this ticket.');
  if (typeof signMessage !== 'function') throw new Error('This wallet cannot sign messages.');

  const query = new URLSearchParams({
    side: String(canonicalSide),
    stake_sompi: String(stakeSompi),
    xonly_hex: xonly,
  });
  const response = await fetch(apiUrl(`/markets/${encodeURIComponent(id)}/join-challenge?${query}`));
  const challenge = await response.json().catch(() => ({}));
  if (!response.ok || !challenge.ok) throw new Error(challenge.error || 'Could not prepare the ticket approval.');

  const nonce = String(challenge.nonce || '');
  const expectedMessage = `covex-market-join:${id}:${canonicalSide}:${xonly}:${stakeSompi}:${nonce}`;
  if (
    !nonce
    || challenge.market_id !== id
    || Number(challenge.side) !== canonicalSide
    || Number(challenge.stake_sompi) !== stakeSompi
    || challenge.xonly_hex !== xonly
    || !sameAddress(challenge.owner_address, address)
    || challenge.message !== expectedMessage
  ) {
    throw new Error('The ticket challenge changed the market, side, amount, or wallet. Nothing was signed.');
  }

  const signature = await signMessage(expectedMessage);
  if (!signature) throw new Error('Wallet did not return a signature.');
  return {
    side: canonicalSide,
    stake_sompi: stakeSompi,
    xonly_hex: xonly,
    signer_address: String(challenge.owner_address),
    signature,
    nonce,
  };
}

/** Sign the creator-selected ticket roster. Unselected unpaid intents are discarded server-side. */
export async function signMarketFreeze(marketId, bidIds, address, signMessage) {
  const id = canonicalMarketId(marketId);
  const selected = canonicalMarketRoster(bidIds);
  if (!address) throw new Error('Connect the wallet that opened this market.');
  if (typeof signMessage !== 'function') throw new Error('This wallet cannot sign messages.');
  const rosterHash = marketRosterHash(selected);
  const query = new URLSearchParams({ bid_ids: selected.join(',') });
  const response = await fetch(apiUrl(`/markets/${encodeURIComponent(id)}/freeze-challenge?${query}`));
  const challenge = await response.json().catch(() => ({}));
  if (!response.ok || !challenge.ok) throw new Error(challenge.error || 'Could not prepare the roster approval.');

  const nonce = String(challenge.nonce || '');
  const returnedIds = Array.isArray(challenge.selected_bid_ids) ? challenge.selected_bid_ids : [];
  const expectedMessage = `covex-market-freeze:${id}:${rosterHash}:${nonce}`;
  if (
    !nonce
    || challenge.market_id !== id
    || !sameAddress(challenge.owner_address, address)
    || challenge.roster_hash !== rosterHash
    || returnedIds.length !== selected.length
    || returnedIds.some((value, index) => value !== selected[index])
    || challenge.message !== expectedMessage
  ) {
    throw new Error('The freeze challenge changed the selected ticket roster or owner. Nothing was signed.');
  }

  const signature = await signMessage(expectedMessage);
  if (!signature) throw new Error('Wallet did not return a signature.');
  return {
    signer_address: String(challenge.owner_address),
    signature,
    nonce,
    bid_ids: selected,
  };
}
