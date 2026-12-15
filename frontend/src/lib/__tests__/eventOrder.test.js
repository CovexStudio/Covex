import { describe, expect, it } from 'vitest';
import {
  applyCreatorPlacement,
  attachCreatorPlacements,
  creatorAddressOf,
  eventCardStatus,
  eventCardTvl,
  eventValueFoot,
  exploreRowKey,
  isGenericExploreTitle,
  lookupCreatorPlacements,
  placementFromPaidStatus,
  shortCreatorAddress,
  designedEventSite,
  publishedSiteTvl,
  chainTvlKas,
  sortPublicEvents,
  sortStudioEventMarkets,
  studioMarketTvlKas,
  uniqueExploreRows,
  withCreatorPlacement,
} from '../eventOrder.js';

const now = 1_000_000;

function market(id, state, sompi, extra = {}) {
  return {
    id,
    state,
    participants: { yes: [{ stake_sompi: sompi }], no: [] },
    ...extra,
  };
}

describe('studio event order', () => {
  it('orders equal MAX events by locked value, including ones still open', () => {
    const rows = [
      market('kaspa-10', 'joining', 0, { placement_rank: 100, placement_expires_at: now + 10 }),
      market('lisbon', 'joining', 0, { placement_rank: 100, placement_expires_at: now + 10 }),
      market('kaspa-8', 'frozen', 200_000_000, { placement_rank: 100, placement_expires_at: now + 10 }),
      market('btc-90', 'funded', 100_000_000, { placement_rank: 100, placement_expires_at: now + 10 }),
    ];
    expect(sortStudioEventMarkets(rows, now).map((m) => m.id)).toEqual([
      'kaspa-8',
      'btc-90',
      'kaspa-10',
      'lisbon',
    ]);
  });

  it('keeps a live MAX event ahead of a higher value event with no subscription', () => {
    const rows = [
      market('rich', 'frozen', 500_000_000),
      market('max-empty', 'joining', 0, { placement_rank: 100, placement_expires_at: now + 10 }),
    ];
    expect(sortStudioEventMarkets(rows, now).map((m) => m.id)).toEqual(['max-empty', 'rich']);
  });

  it('ranks a MAX website ahead of a richer unpaid interactive website', () => {
    const rows = [
      { id: 'free-rich', tvl_kas: 12 },
      { id: 'max-small', tvl_kas: 1, placement_rank: 100, placement_expires_at: now + 10 },
    ];
    expect(sortPublicEvents(rows, (row) => Number(row.tvl_kas) || 0, now).map((row) => row.id))
      .toEqual(['max-small', 'free-rich']);
  });

  it('drops an expired MAX window and orders by value', () => {
    const rows = [
      market('expired-max', 'joining', 0, { placement_rank: 100, placement_expires_at: now - 1 }),
      market('funded', 'frozen', 100_000_000),
    ];
    expect(sortStudioEventMarkets(rows, now)[0].id).toBe('funded');
  });

  it('ranks PRO under MAX, then uses value inside the lower rank', () => {
    const rows = [
      market('pro-rich', 'frozen', 900_000_000, { placement_rank: 50, placement_expires_at: now + 10 }),
      market('max-small', 'joining', 0, { placement_rank: 100, placement_expires_at: now + 10 }),
      market('plain', 'frozen', 50_000_000),
    ];
    expect(sortStudioEventMarkets(rows, now).map((m) => m.id)).toEqual([
      'max-small',
      'pro-rich',
      'plain',
    ]);
  });

  it('reads stake from a yes/no map and ignores an empty participant list', () => {
    expect(studioMarketTvlKas({ participants: [], bids: [{ side: 0, stake_sompi: 50_000_000 }] })).toBe(0.5);
    expect(studioMarketTvlKas({
      participants: { yes: [{ stake_sompi: 100_000_000 }], no: [{ stake_sompi: 100_000_000 }] },
    })).toBe(2);
  });
});

describe('publishedSiteTvl', () => {
  it('ranks from the published kit, not a later live hop reading', () => {
    expect(publishedSiteTvl(
      { current_balance_kas: 0, amount_kaspa: 2 },
      { theme: { raffle_kit: { seedSompi: 200000000, slots: [1, 1, null, null, null, null, null, null, null, null] } } },
    )).toBe(22);
    expect(publishedSiteTvl({ current_balance_kas: 5, amount_kaspa: 1 }, {})).toBe(5);
  });

  it('reads live_lock.kit when raffle_kit is empty and does not treat an empty board as zero over a hop figure', () => {
    expect(publishedSiteTvl(
      { current_balance_kas: 0, amount_kaspa: 2 },
      { theme: { live_lock: { kit: { seedSompi: 200000000, slots: [1, 1, null, null, null, null, null, null, null, null] } } } },
    )).toBe(22);
    expect(publishedSiteTvl(
      { current_balance_kas: 0, amount_kaspa: 2 },
      { theme: { raffle_kit: { seedSompi: 0, slots: Array(50).fill(null) }, live_lock: { kas: 6 } } },
    )).toBe(6);
  });
});

describe('one public event order', () => {
  it('puts a live MAX covenant ahead of a richer unpaid event, then uses locked value', () => {
    const rows = [
      { id: 'standing', tvl_kas: 0 },
      { id: 'rich', tvl_kas: 9 },
      { id: 'max-small', tvl_kas: 0, placement_rank: 100, placement_expires_at: now + 10 },
      { id: 'max-big', tvl_kas: 4, placement_rank: 100, placement_expires_at: now + 10 },
    ];
    expect(sortPublicEvents(rows, (row) => row.tvl_kas, now).map((row) => row.id)).toEqual([
      'max-big',
      'max-small',
      'rich',
      'standing',
    ]);
  });

  it('when both are MAX, locked value beats a newer timestamp', () => {
    const rows = [
      { id: 'new-small', tvl_kas: 1, timestamp: 900, placement_rank: 100, placement_expires_at: now + 10 },
      { id: 'old-large', tvl_kas: 9, timestamp: 100, placement_rank: 100, placement_expires_at: now + 10 },
    ];
    expect(sortPublicEvents(rows, (row) => row.tvl_kas, now).map((row) => row.id)).toEqual([
      'old-large',
      'new-small',
    ]);
  });

  it('orders by MAX, then PRO, then TVL, and never puts a designed free site above MAX', () => {
    const rows = [
      { id: 'default-max', tvl_kas: 12, designed: false, placement_rank: 100, placement_expires_at: now + 10 },
      { id: 'designed-free', tvl_kas: 1, designed: true },
      { id: 'designed-max-small', tvl_kas: 2, designed: true, placement_rank: 100, placement_expires_at: now + 10 },
      { id: 'designed-max-rich', tvl_kas: 6, designed: true, placement_rank: 100, placement_expires_at: now + 10 },
    ];
    expect(sortPublicEvents(rows, (row) => row.tvl_kas, now).map((row) => row.id)).toEqual([
      'default-max',
      'designed-max-rich',
      'designed-max-small',
      'designed-free',
    ]);
  });

  it('keeps a small MAX ahead of a richer PRO, and a small BUILDER ahead of a richer unpaid row', () => {
    const rows = [
      { id: 'pro-rich', tvl_kas: 90, placement_rank: 50, placement_expires_at: now + 10 },
      { id: 'max-small', tvl_kas: 1, placement_rank: 100, placement_expires_at: now + 10 },
      { id: 'builder-mid', tvl_kas: 40, placement_rank: 10, placement_expires_at: now + 10 },
      { id: 'free-large', tvl_kas: 80 },
    ];
    expect(sortPublicEvents(rows, (row) => row.tvl_kas, now).map((row) => row.id)).toEqual([
      'max-small',
      'pro-rich',
      'builder-mid',
      'free-large',
    ]);
  });
});

describe('designed Studio sites', () => {
  it('counts a photographed puck with a human name', () => {
    expect(designedEventSite({
      name: 'Lucky Kaspian',
      catalog: {
        name: 'Lucky Kaspian',
        visible: true,
        backgroundImage: '/event-photos/lucky-kaspian-hero.jpg',
        blocks: [{ type: 'TicketBoard' }, { type: 'HeroImage' }],
      },
    })).toBe(true);
  });

  it('counts a named match list as a designed site', () => {
    expect(designedEventSite({
      name: 'Keepsake',
      catalog: {
        name: 'Keepsake',
        visible: true,
        blocks: [{ type: 'MatchList', props: { shape: 'price_line' } }],
      },
    })).toBe(true);
    expect(designedEventSite({
      name: 'P2sh Silverscript',
      catalog: {
        name: 'P2sh Silverscript',
        visible: true,
        blocks: [{ type: 'MatchList', props: { shape: 'price_line' } }],
      },
    })).toBe(false);
  });

  it('leaves opcode chrome and generic names as the default page', () => {
    expect(designedEventSite({
      name: 'P2sh Silverscript',
      catalog: {
        name: 'P2sh Silverscript',
        visible: true,
        blocks: [{ type: 'OpcodeActionBar' }, { type: 'AddressCard' }],
      },
    })).toBe(false);
    expect(designedEventSite({ catalog: { missing: true } })).toBe(false);
    expect(designedEventSite({
      covenant: { redeem_kind: 'chess_clock', has_custom_ui: true },
      name: 'P2sh Chess Clock',
    })).toBe(true);
  });
});

describe('Explore card titles and identity', () => {
  it('treats empty, typed, and P2SH labels as generic', () => {
    expect(isGenericExploreTitle('')).toBe(true);
    expect(isGenericExploreTitle('Your key')).toBe(true);
    expect(isGenericExploreTitle('Covenant')).toBe(true);
    expect(isGenericExploreTitle('Script Commitment')).toBe(true);
    expect(isGenericExploreTitle('P2sh Chess Clock')).toBe(true);
    expect(isGenericExploreTitle('Chess')).toBe(false);
  });

  it('dedupes standing, market, and hopped covenant rows', () => {
    const rows = [
      { kind: 'standing', id: 'standing-chess' },
      { kind: 'standing', id: 'standing-chess' },
      { kind: 'covenant', covenant: { tx_id: 'aa'.repeat(32) } },
      { kind: 'covenant', covenant: { tx_id: `${'aa'.repeat(32)}:0` }, catalogLiveTx: 'aa'.repeat(32) },
    ];
    expect(uniqueExploreRows(rows)).toHaveLength(2);
    expect(exploreRowKey(rows[0])).toBe('standing:standing-chess');
  });
});

describe('creator subscription mark', () => {
  it('accepts only an active paid window', () => {
    expect(placementFromPaidStatus({
      status: 'active',
      highest_tier: 'MAX',
      expires_at: now + 5,
    }, now)).toEqual({
      placement_rank: 100,
      placement_expires_at: now + 5,
      creator_tier: 'MAX',
    });
    expect(placementFromPaidStatus({
      status: 'lapsed',
      highest_tier: null,
      lapsed_tier: 'MAX',
      expires_at: now - 1,
    }, now)).toBeNull();
    expect(placementFromPaidStatus({ status: 'free' }, now)).toBeNull();
    expect(placementFromPaidStatus({ status: 'unavailable' }, now)).toBeNull();
    expect(placementFromPaidStatus({ status: 'active', highest_tier: 'MAX', expires_at: now - 1 }, now)).toBeNull();
    expect(placementFromPaidStatus({
      status: 'active',
      highest_tier: 'BUILDER',
      expires_at: now + 5,
    }, now)).toEqual({
      placement_rank: 10,
      placement_expires_at: now + 5,
      creator_tier: 'BUILDER',
    });
  });

  it('does not treat a stored tier word as a live subscription', () => {
    const row = withCreatorPlacement({ id: 'a', verified_tier: 'MAX' }, { status: 'free' }, now);
    expect(row.placement_rank).toBeUndefined();
    expect(row.creator_tier).toBeUndefined();
  });

  it('stamps each creator from the paid-status read and leaves a failed read unmarked', async () => {
    const rows = [
      { id: 'a', creator_address: 'kaspa:paid' },
      { id: 'b', creator_address: 'kaspa:quiet' },
      { id: 'c', creator_address: '' },
    ];
    const stamped = await attachCreatorPlacements(rows, async (addr) => {
      if (addr === 'kaspa:paid') {
        return { status: 'active', highest_tier: 'MAX', expires_at: now + 9 };
      }
      if (addr === 'kaspa:quiet') throw new Error('paid-status down');
      return { status: 'free' };
    }, now);
    expect(stamped[0].creator_tier).toBe('MAX');
    expect(stamped[0].placement_rank).toBe(100);
    expect(stamped[1].creator_tier).toBeUndefined();
    expect(stamped[2].creator_tier).toBeUndefined();
  });

  it('stamps a covenant from creator_addr and never from the covenant address', async () => {
    const rows = [
      {
        tx_id: 'lock',
        network: 'mainnet',
        creator_addr: 'kaspa:paid',
        address: 'kaspa:p2sh-not-the-creator',
      },
      {
        tx_id: 'stale',
        network: 'mainnet',
        creator_addr: 'kaspatest:qqold',
        address: 'kaspa:p2sh-mainnet',
      },
    ];
    const stamped = await attachCreatorPlacements(rows, async () => ({
      status: 'active',
      highest_tier: 'PRO',
      expires_at: now + 4,
    }), now);
    expect(creatorAddressOf(rows[0])).toBe('kaspa:paid');
    expect(creatorAddressOf(rows[1])).toBe('');
    expect(stamped[0].creator_tier).toBe('PRO');
    expect(stamped[0].placement_rank).toBe(50);
    expect(stamped[1].creator_tier).toBeUndefined();
    expect(creatorAddressOf({ network: 'mainnet', address: 'kaspa:p2sh-not-the-creator' })).toBe('');
  });

  it('clears a stored tier when the paid-status window is inactive and keeps a failed read', async () => {
    const found = await lookupCreatorPlacements(
      ['kaspa:paid', 'kaspa:free', 'kaspa:down'],
      async (addr) => {
        if (addr === 'kaspa:paid') return { status: 'active', highest_tier: 'MAX', expires_at: now + 3 };
        if (addr === 'kaspa:free') return { status: 'free' };
        throw new Error('paid-status down');
      },
      now,
    );
    expect(found['kaspa:paid'].creator_tier).toBe('MAX');
    expect(found['kaspa:free']).toBeNull();
    expect(found['kaspa:down']).toBeUndefined();
    const cleared = applyCreatorPlacement(
      { creator_addr: 'kaspa:free', network: 'mainnet', verified_tier: 'MAX', placement_rank: 100 },
      found,
    );
    expect(cleared.creator_tier).toBeUndefined();
    expect(cleared.placement_rank).toBeUndefined();
    expect(cleared.verified_tier).toBe('MAX');
  });

  it('shortens a wallet without dropping the prefix or the tail', () => {
    const addr = 'kaspa:qzndvzfdmma2q9zce0fszuencaqpjlds5h09xngrhkj0qav92rtzswaygcmk4';
    expect(shortCreatorAddress(addr)).toBe('kaspa:qzndvz...gcmk4');
    expect(shortCreatorAddress('kaspa:short')).toBe('kaspa:short');
    expect(shortCreatorAddress('')).toBe('');
  });

  it('keeps locked KAS and drops a spot quote', () => {
    expect(eventCardTvl('5 KAS')).toBe('5 KAS');
    expect(eventCardTvl('3 KAS · $0.04455')).toBe('3 KAS');
    expect(eventCardTvl('Reading the lock')).toBe('-');
    expect(eventCardTvl('0 KAS')).toBe('0 KAS');
    expect(eventCardTvl('')).toBe('-');
    expect(eventCardTvl('$0.04455')).toBe('-');
    expect(eventValueFoot('5 KAS', '$0.04539')).toBe('5 KAS');
    expect(eventValueFoot('2 KAS', '')).toBe('2 KAS');
    expect(eventValueFoot('', '$83,656.29')).toBe('');
    expect(eventCardStatus('Open')).toBe('Open');
    expect(eventCardStatus('Open for tickets')).toBe('Open');
    expect(eventCardStatus('ACTIVE')).toBe('Active');
    expect(eventCardStatus('Awaiting resolution')).toBe('Awaiting');
    expect(eventCardStatus('Settled on-chain')).toBe('Settled');
    expect(eventCardStatus('SPENT')).toBe('Settled');
    expect(eventCardStatus('Parked')).toBe('Parked');
    expect(eventCardStatus('Resolution overdue')).toBe('Resolution overdue');
    expect(eventCardStatus('')).toBe('Unverified');
  });
});

describe('chainTvlKas', () => {
  it('prefers the indexer tvl_kas field, then current_balance_kas, and never a deploy snapshot or a kit', () => {
    expect(chainTvlKas({ tvl_kas: 4, current_balance_kas: 9, amount_kaspa: 20 })).toBe(4);
    expect(chainTvlKas({ current_balance_kas: 9, amount_kaspa: 20 })).toBe(9);
    expect(chainTvlKas({ amount_kaspa: 20 })).toBe(0);
    expect(chainTvlKas({ current_balance_kas: 0, amount_kaspa: 20 })).toBe(0);
  });
});
