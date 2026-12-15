import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildHiddenMarketPublicationIndex,
  canOfferMarketRefund,
  canonicalMarketPublicationName,
  canonicalMarketRoster,
  isPublishedCovenantCatalogueEligible,
  marketCapabilities,
  marketHidesPublishedShell,
  marketIsListedEvent,
  marketIsOpenForCatalogue,
  marketLifecycle,
  marketLifecycleLabel,
  marketDeployOutpointIndex,
  marketRosterHash,
  marketStakeSompi,
  splitMarketListRows,
  signMarketCreation,
  signMarketFreeze,
  signMarketJoin,
} from '../marketOwnership.js';

afterEach(() => {
  vi.restoreAllMocks();
});

const REQUEST_ID = 'a'.repeat(64);
const ADDRESS = 'kaspa:qbookingowner';
const MARKET_ID = '11111111-1111-4111-8111-111111111111';
const XONLY = 'b'.repeat(64);

describe('market creation ownership', () => {
  it('signs only the exact challenge for the attestor booking owner', async () => {
    const nonce = 'nonce-1';
    const message = `covex-market-create:${REQUEST_ID}:${nonce}`;
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true,
      json: async () => ({
        ok: true,
        request_id: REQUEST_ID,
        owner_address: ADDRESS,
        question: 'Will KAS close above the strike?',
        nonce,
        message,
      }),
    })));
    const signMessage = vi.fn(async () => 'signed');

    await expect(signMarketCreation(REQUEST_ID.toUpperCase(), ADDRESS, signMessage)).resolves.toEqual({
      request_id: REQUEST_ID,
      signer_address: ADDRESS,
      signature: 'signed',
      nonce,
      question: 'Will KAS close above the strike?',
    });
    expect(fetch).toHaveBeenCalledWith(expect.stringContaining(`/markets/create-challenge/${REQUEST_ID}`));
    expect(signMessage).toHaveBeenCalledWith(message);
  });

  it('lets the connected wallet open a booking that names no owner', async () => {
    const nonce = 'nonce-open';
    const message = `covex-market-create:${REQUEST_ID}:${nonce}`;
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true,
      json: async () => ({
        ok: true,
        request_id: REQUEST_ID,
        owner_address: null,
        question: 'Will the temperature in Lisbon be at least 18 C?',
        nonce,
        message,
      }),
    })));
    const signMessage = vi.fn(async () => 'signed-open');

    await expect(signMarketCreation(REQUEST_ID, ADDRESS, signMessage)).resolves.toEqual({
      request_id: REQUEST_ID,
      signer_address: ADDRESS,
      signature: 'signed-open',
      nonce,
      question: 'Will the temperature in Lisbon be at least 18 C?',
    });
    expect(signMessage).toHaveBeenCalledWith(message);
  });

  it('refuses another wallet before asking it to sign', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true,
      json: async () => ({
        ok: true,
        request_id: REQUEST_ID,
        owner_address: 'kaspa:qsomeoneelse',
        nonce: 'n',
        message: `covex-market-create:${REQUEST_ID}:n`,
      }),
    })));
    const signMessage = vi.fn();

    await expect(signMarketCreation(REQUEST_ID, ADDRESS, signMessage))
      .rejects.toThrow('does not match this booking and wallet');
    expect(signMessage).not.toHaveBeenCalled();
  });

  it('refuses a substituted server message and malformed request id', async () => {
    const signMessage = vi.fn();
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    await expect(signMarketCreation('short', ADDRESS, signMessage))
      .rejects.toThrow('64-character request id');
    expect(fetchMock).not.toHaveBeenCalled();

    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({
        ok: true,
        request_id: REQUEST_ID,
        owner_address: ADDRESS,
        nonce: 'n',
        message: 'sign something else',
      }),
    });
    await expect(signMarketCreation(REQUEST_ID, ADDRESS, signMessage))
      .rejects.toThrow('Nothing was signed');
    expect(signMessage).not.toHaveBeenCalled();
  });
});

describe('market capability gate', () => {
  it('fails closed when flags are missing or contradict recovery-only mode', () => {
    expect(marketCapabilities(null)).toMatchObject({
      fundingEnabled: false,
      settlementEnabled: false,
      recoveryOnly: true,
    });
    expect(marketCapabilities({
      recovery_only: true,
      new_market_funding_enabled: true,
      settlement_broadcast_enabled: true,
    })).toMatchObject({ fundingEnabled: false, settlementEnabled: false, recoveryOnly: true });
  });

  it('enables actions only from an explicit non-recovery capability response', () => {
    expect(marketCapabilities({
      recovery_only: false,
      new_market_funding_enabled: true,
      settlement_broadcast_enabled: true,
      capability_reason: 'ready',
    })).toEqual({ fundingEnabled: true, settlementEnabled: true, recoveryOnly: false, reason: 'ready' });
  });
});

describe('market refund visibility', () => {
  const bid = { state: 'locked', xonly_hex: XONLY };

  it('requires an explicit fresh chain verification and the exact ticket owner', () => {
    const market = { state: 'expired', ticket_chain_status_verified: true };
    expect(canOfferMarketRefund(market, bid, ADDRESS, XONLY)).toBe(true);
    expect(canOfferMarketRefund({ state: 'expired' }, bid, ADDRESS, XONLY)).toBe(false);
    expect(canOfferMarketRefund({ ...market, ticket_chain_status_verified: false }, bid, ADDRESS, XONLY)).toBe(false);
    expect(canOfferMarketRefund(market, bid, ADDRESS, 'c'.repeat(64))).toBe(false);
    expect(canOfferMarketRefund(market, { ...bid, state: 'intent' }, ADDRESS, XONLY)).toBe(false);
  });
});

describe('market catalogue lifecycle', () => {
  it('omits ticketless expired shells and keeps funded history reachable', () => {
    const open = {
      id: 'open',
      state: 'joining',
      attestor_status: 'pending',
      admission_open: true,
      recovery_only: false,
      new_market_funding_enabled: true,
      participants: [],
    };
    const stale = { id: 'stale', state: 'expired', participants: [] };
    const refund = { id: 'refund', state: 'expired', participants: { yes: [{ stake_sompi: 1 }], no: [] } };
    const settled = { id: 'settled', state: 'settled', participants: [] };
    const unverified = { id: 'unverified', state: 'expired', lifecycle: 'recovery_status_unverified', has_locked_tickets: false };

    expect(splitMarketListRows([open, stale, refund, settled, unverified])).toEqual({
      active: [open],
      closed: [refund, settled, unverified],
    });
    expect(marketLifecycleLabel(unverified)).toBe('Ticket status unavailable');
    expect(splitMarketListRows(null)).toEqual({ active: [], closed: [] });
  });

  it('keeps resolved outcome state separate from ticket settlement state', () => {
    const claimable = {
      state: 'expired',
      attestor_status: 'usable',
      participants: { yes: [{ stake_sompi: 1 }], no: [] },
    };
    const refundable = {
      state: 'expired',
      attestor_status: 'closed_unusable',
      participants: { yes: [], no: [{ stake_sompi: 1 }] },
    };
    expect(marketLifecycle(claimable)).toBe('resolved_recovery_only');
    expect(marketLifecycleLabel(claimable)).toBe('Resolved, recovery only');
    expect(marketLifecycle(refundable)).toBe('refund_path_retained');
    expect(splitMarketListRows([claimable, refundable])).toEqual({
      active: [],
      closed: [claimable, refundable],
    });
  });

  it('trusts explicit locked-ticket truth and keeps unknown states visible', () => {
    const terminalWithoutLockedTickets = {
      state: 'expired',
      attestor_status: 'usable',
      has_locked_tickets: false,
      participants: { yes: [{ stake_sompi: 1 }], no: [] },
    };
    const terminalWithLockedTickets = {
      state: 'expired',
      attestor_status: 'usable',
      has_locked_tickets: true,
    };
    const futureState = { state: 'future_state', lifecycle: 'future_lifecycle' };

    expect(marketLifecycle(terminalWithoutLockedTickets)).toBe('resolved');
    expect(marketLifecycle(terminalWithLockedTickets)).toBe('resolved_recovery_only');
    expect(marketLifecycleLabel(futureState)).toBe('Status unavailable');
    expect(splitMarketListRows([terminalWithoutLockedTickets, terminalWithLockedTickets, futureState])).toEqual({
      active: [],
      closed: [terminalWithLockedTickets, futureState],
    });
  });

  it('never presents quarantined or invalid attestor data as a resolved outcome', () => {
    const quarantined = {
      state: 'expired',
      attestor_status: 'quarantined',
      outcome_resolved_at: null,
      has_locked_tickets: false,
    };
    const invalid = {
      state: 'joining',
      attestor_status: 'invalid',
      has_locked_tickets: false,
    };
    expect(marketLifecycle(quarantined)).toBe('attestation_quarantined');
    expect(marketLifecycleLabel(quarantined)).toBe('Attestation quarantined');
    expect(marketLifecycle(invalid)).toBe('attestation_invalid');
    expect(marketLifecycleLabel(invalid)).toBe('Attestation invalid');
    expect(splitMarketListRows([quarantined, invalid])).toEqual({ active: [], closed: [] });
  });

  it('uses the authoritative chain deadline to stop displaying overdue events as active', () => {
    const overdue = {
      state: 'joining',
      attestor_status: 'pending',
      resolution_deadline_daa: 100,
      current_daa: 100,
      has_locked_tickets: false,
    };
    expect(marketLifecycle(overdue)).toBe('resolution_overdue');
    expect(marketLifecycleLabel(overdue)).toBe('Resolution overdue');
    expect(splitMarketListRows([overdue])).toEqual({ active: [], closed: [] });
    expect(marketIsOpenForCatalogue(overdue)).toBe(false);
    const waiting = {
      state: 'funded',
      attestor_status: 'pending',
      resolution_deadline_daa: 100,
      current_daa: 200,
      attestor_waiting_for_deadline: true,
      has_locked_tickets: true,
    };
    expect(marketLifecycle(waiting)).toBe('awaiting_resolution');
    expect(marketIsListedEvent(waiting)).toBe(true);
    expect(marketIsListedEvent(overdue)).toBe(false);
    expect(marketIsOpenForCatalogue({
      state: 'joining',
      attestor_status: 'invalid',
      admission_open: true,
    })).toBe(false);
    expect(marketIsOpenForCatalogue({
      state: 'joining',
      attestor_status: 'pending',
      admission_open: false,
    })).toBe(false);
    expect(marketIsOpenForCatalogue({
      state: 'joining',
      attestor_status: 'pending',
      admission_open: true,
      recovery_only: false,
      new_market_funding_enabled: true,
    })).toBe(true);
    expect(marketLifecycle({
      state: 'joining',
      attestor_status: 'pending',
      resolution_deadline_daa: 100,
      current_daa: 90,
      attestor_observed_tip_daa: 101,
    })).toBe('resolution_overdue');
  });

  it('does not coerce missing DAA fields to zero and call a fresh event overdue', () => {
    expect(marketLifecycle({
      state: 'joining',
      attestor_status: 'pending',
      admission_open: true,
      recovery_only: false,
      new_market_funding_enabled: true,
      resolution_deadline_daa: null,
      current_daa: undefined,
      attestor_observed_tip_daa: '',
    })).toBe('open');
  });

  it('never advertises ticket admission when capabilities or owner admission are closed', () => {
    const recoveryOnly = {
      state: 'joining',
      lifecycle: 'open',
      attestor_status: 'pending',
      admission_open: true,
      recovery_only: true,
      new_market_funding_enabled: true,
      has_locked_tickets: false,
    };
    const ownerPaused = {
      state: 'joining',
      lifecycle: 'open',
      attestor_status: 'pending',
      admission_open: false,
      recovery_only: false,
      new_market_funding_enabled: true,
    };
    const unavailable = {
      state: 'joining',
      attestor_status: 'unavailable',
      admission_open: true,
      recovery_only: false,
      new_market_funding_enabled: true,
    };

    expect(marketLifecycle(recoveryOnly)).toBe('recovery_only');
    expect(marketLifecycleLabel(recoveryOnly)).toBe('View only, ticket funding paused');
    expect(marketIsOpenForCatalogue(recoveryOnly)).toBe(false);
    expect(splitMarketListRows([recoveryOnly])).toEqual({ active: [], closed: [] });

    expect(marketLifecycle(ownerPaused)).toBe('admission_paused');
    expect(marketLifecycleLabel(ownerPaused)).toBe('Ticket admission paused');
    expect(marketIsOpenForCatalogue(ownerPaused)).toBe(false);

    expect(marketLifecycle(unavailable)).toBe('attestor_unavailable');
    expect(marketIsOpenForCatalogue(unavailable)).toBe(false);
  });
});

describe('published event catalogue lifecycle', () => {
  const KAS_MARKET_ID = '60ff025d-7039-48d1-b2b4-1cf55b92c6ac';
  const BTC_MARKET_ID = 'ca156dee-7be2-4804-90f7-0a12a15b028b';
  const kasCovenant = {
    tx_id: '22be1afd385a89a4b2a3fb3fce27e7f2b1e96c9bb8163446b3cf3b8928b7c7e0:0',
    covenant_type: 'p2sh-binary_oracle_select',
    has_custom_ui: true,
  };
  const btcCovenant = {
    tx_id: 'a6db3549540085d8252efbe3ab81027165f747e212c3a2ba3bc608928b45e258:0',
    covenant_type: 'p2sh-binary_oracle_select',
    has_custom_ui: true,
  };
  const kasConfig = { name: 'Kaspa 4 cents (resolved)', resolutionMode: 'oracle', theme: {} };
  const btcConfig = { name: 'Bitcoin 80k (resolved)', resolutionMode: 'oracle', theme: {} };

  it('hides the September 18 shells for supplied and derived quarantine lifecycles', () => {
    const suppliedLifecycle = {
      id: KAS_MARKET_ID,
      display_name: 'Kaspa 4 cents',
      lifecycle: 'attestation_quarantined',
      state: 'expired',
      has_locked_tickets: false,
      outcome_resolved_at: null,
      settle_tx_id: null,
    };
    const derivedLifecycle = {
      id: BTC_MARKET_ID,
      display_name: 'Bitcoin 80k',
      state: 'expired',
      attestor_status: 'quarantined',
      has_locked_tickets: false,
      participants: [],
      outcome_resolved_at: null,
      settle_tx_id: null,
    };
    const hidden = buildHiddenMarketPublicationIndex([suppliedLifecycle, derivedLifecycle]);

    expect(marketHidesPublishedShell(suppliedLifecycle)).toBe(true);
    expect(marketHidesPublishedShell(derivedLifecycle)).toBe(true);
    expect(hidden.marketIds).toEqual(new Set([KAS_MARKET_ID, BTC_MARKET_ID]));
    expect(isPublishedCovenantCatalogueEligible(kasCovenant, kasConfig, hidden, true)).toBe(false);
    expect(isPublishedCovenantCatalogueEligible(btcCovenant, btcConfig, hidden, true)).toBe(false);
  });

  it('uses only the exact legacy name after removing a trailing resolved marker', () => {
    expect(canonicalMarketPublicationName('  Kaspa 4 cents (resolved) ')).toBe('kaspa 4 cents');
    expect(canonicalMarketPublicationName('Kaspa: 4 cents (resolved)')).toBe('kaspa: 4 cents');
    expect(canonicalMarketPublicationName('Kaspa 4 cents resolved')).toBe('kaspa 4 cents resolved');
  });

  it('keeps same-name non-oracle pages and markets with buyer funds discoverable', () => {
    const quarantinedWithTicket = {
      id: KAS_MARKET_ID,
      display_name: 'Kaspa 4 cents',
      lifecycle: 'attestation_quarantined',
      has_locked_tickets: true,
      outcome_resolved_at: null,
      settle_tx_id: null,
    };
    const hidden = buildHiddenMarketPublicationIndex([quarantinedWithTicket]);
    const sameNameNonOracle = { ...kasCovenant, covenant_type: 'p2sh-singlesig' };

    expect(marketHidesPublishedShell(quarantinedWithTicket)).toBe(false);
    expect(isPublishedCovenantCatalogueEligible(kasCovenant, kasConfig, hidden, true)).toBe(true);
    expect(isPublishedCovenantCatalogueEligible(sameNameNonOracle, kasConfig, {
      marketIds: new Set(),
      displayNames: new Set(['kaspa 4 cents']),
    }, true)).toBe(true);
  });

  it('supports a structured market id and waits fail-closed for verified inputs', () => {
    const hidden = {
      marketIds: new Set([KAS_MARKET_ID]),
      displayNames: new Set(),
    };
    const structuredConfig = {
      name: 'Any title',
      resolutionMode: 'oracle',
      theme: { market: { market_id: KAS_MARKET_ID } },
    };

    expect(isPublishedCovenantCatalogueEligible(kasCovenant, structuredConfig, hidden, true)).toBe(false);
    expect(isPublishedCovenantCatalogueEligible(kasCovenant, structuredConfig, hidden, false)).toBe(false);
    expect(isPublishedCovenantCatalogueEligible(kasCovenant, null, hidden, true)).toBe(true);
    expect(isPublishedCovenantCatalogueEligible({
      covenant_type: 'p2sh-singlesig',
      has_custom_ui: true,
    }, null, hidden, false)).toBe(true);
    expect(isPublishedCovenantCatalogueEligible({
      tx_id: '41e94b872c9bab17aadc4f2c9abba248f123709144902c5c1da05014ab811737:0',
      covenant_type: 'p2sh-binary_oracle_select',
      has_custom_ui: true,
    }, { name: 'The Night Reveal', surface: 'puck' }, hidden, true)).toBe(true);
  });

  it('does not suppress a terminal record that has a usable outcome or settlement', () => {
    const base = {
      state: 'expired',
      attestor_status: 'quarantined',
      has_locked_tickets: false,
    };
    expect(marketHidesPublishedShell({ ...base, outcome_resolved_at: '2026-09-18T18:00:00Z' })).toBe(false);
    expect(marketHidesPublishedShell({ ...base, settle_tx_id: 'a'.repeat(64) })).toBe(false);
  });
});

describe('market ticket funding outpoint', () => {
  it('extracts the output index only when it belongs to the returned deploy transaction', () => {
    const txId = 'b'.repeat(64);
    expect(marketDeployOutpointIndex({ deploy_tx_id: txId, outpoint: `${txId}:0` })).toBe(0);
    expect(marketDeployOutpointIndex({ deploy_tx_id: txId, outpoint: `${txId}:17` })).toBe(17);
    expect(() => marketDeployOutpointIndex({ deploy_tx_id: txId, outpoint: `${'c'.repeat(64)}:0` }))
      .toThrow('exact covenant outpoint');
    expect(() => marketDeployOutpointIndex({ deploy_tx_id: txId, outpoint: `${txId}:not-a-number` }))
      .toThrow('exact covenant outpoint');
  });
});

describe('market ticket ownership', () => {
  it('converts decimal KAS to exact sompi without rounding', () => {
    expect(marketStakeSompi('0.5')).toBe(50000000);
    expect(marketStakeSompi('1.00000001')).toBe(100000001);
    expect(() => marketStakeSompi('0.49999999')).toThrow('at least 0.5');
    expect(() => marketStakeSompi('1.000000001')).toThrow('8 decimal');
    expect(() => marketStakeSompi('1e2')).toThrow('KAS amount');
  });

  it('signs only the exact market, side, stake and refund key', async () => {
    const nonce = 'join-nonce';
    const stakeSompi = 125000000;
    const message = `covex-market-join:${MARKET_ID}:1:${XONLY}:${stakeSompi}:${nonce}`;
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true,
      json: async () => ({
        ok: true,
        market_id: MARKET_ID,
        side: 1,
        stake_sompi: stakeSompi,
        xonly_hex: XONLY,
        owner_address: ADDRESS,
        nonce,
        message,
      }),
    })));
    const signMessage = vi.fn(async () => 'ticket-signature');

    await expect(signMarketJoin(MARKET_ID, 1, stakeSompi, XONLY, ADDRESS, signMessage)).resolves.toEqual({
      side: 1,
      stake_sompi: stakeSompi,
      xonly_hex: XONLY,
      signer_address: ADDRESS,
      signature: 'ticket-signature',
      nonce,
    });
    expect(fetch).toHaveBeenCalledWith(expect.stringContaining(`/markets/${MARKET_ID}/join-challenge?`));
    expect(signMessage).toHaveBeenCalledWith(message);
  });

  it('refuses a substituted join term before asking the wallet to sign', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true,
      json: async () => ({
        ok: true,
        market_id: MARKET_ID,
        side: 0,
        stake_sompi: 50000001,
        xonly_hex: XONLY,
        owner_address: ADDRESS,
        nonce: 'n',
        message: `covex-market-join:${MARKET_ID}:0:${XONLY}:50000001:n`,
      }),
    })));
    const signMessage = vi.fn();
    await expect(signMarketJoin(MARKET_ID, 0, 50000000, XONLY, ADDRESS, signMessage))
      .rejects.toThrow('changed the market, side, amount, or wallet');
    expect(signMessage).not.toHaveBeenCalled();
  });
});

describe('creator-signed market roster', () => {
  it('sorts the roster and matches the server BLAKE2b-256 contract', () => {
    expect(canonicalMarketRoster(['bid-b', 'bid-a'])).toEqual(['bid-a', 'bid-b']);
    expect(marketRosterHash(['bid-b', 'bid-a']))
      .toBe('646f8f944893de36c6009e87c79323f84419e1a698d0c6857e46ca5621b4d8ca');
    expect(() => canonicalMarketRoster(['bid-a', 'bid-a'])).toThrow('duplicate');
    expect(() => canonicalMarketRoster(Array.from({ length: 9 }, (_, index) => `bid-${index}`)))
      .toThrow('at most 8');
  });

  it('signs the exact selected roster and returns canonical bid ids', async () => {
    const selected = ['bid-a', 'bid-b'];
    const rosterHash = marketRosterHash(selected);
    const nonce = 'freeze-nonce';
    const message = `covex-market-freeze:${MARKET_ID}:${rosterHash}:${nonce}`;
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true,
      json: async () => ({
        ok: true,
        market_id: MARKET_ID,
        owner_address: ADDRESS,
        selected_bid_ids: selected,
        roster_hash: rosterHash,
        nonce,
        message,
      }),
    })));
    const signMessage = vi.fn(async () => 'freeze-signature');

    await expect(signMarketFreeze(MARKET_ID, ['bid-b', 'bid-a'], ADDRESS, signMessage)).resolves.toEqual({
      signer_address: ADDRESS,
      signature: 'freeze-signature',
      nonce,
      bid_ids: selected,
    });
    expect(signMessage).toHaveBeenCalledWith(message);
  });

  it('refuses a substituted roster before asking the wallet to sign', async () => {
    const rosterHash = marketRosterHash(['bid-a']);
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true,
      json: async () => ({
        ok: true,
        market_id: MARKET_ID,
        owner_address: ADDRESS,
        selected_bid_ids: ['bid-c'],
        roster_hash: rosterHash,
        nonce: 'n',
        message: `covex-market-freeze:${MARKET_ID}:${rosterHash}:n`,
      }),
    })));
    const signMessage = vi.fn();
    await expect(signMarketFreeze(MARKET_ID, ['bid-a'], ADDRESS, signMessage))
      .rejects.toThrow('changed the selected ticket roster or owner');
    expect(signMessage).not.toHaveBeenCalled();
  });
});
