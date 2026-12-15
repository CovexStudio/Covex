// Placement comes from the server's live paid account window. Historic tier labels
// and creator-authored Studio metadata never confer placement priority.
// Paid windows rank MAX, then PRO, then BUILDER, then everyone else.
// A higher lock never lifts a lower tier. Inside a tier, on-chain TVL
// descending, then newest. These weights match the backend tier_rank_for
// values (MAX 100, PRO 50, BUILDER 10, else 0).

export const PLACEMENT_RANK = Object.freeze({ MAX: 100, PRO: 50, BUILDER: 10 });
export const ACTIVE_PLACEMENT_RANKS = Object.freeze([
  PLACEMENT_RANK.MAX,
  PLACEMENT_RANK.PRO,
  PLACEMENT_RANK.BUILDER,
]);

export function activePlacementRank(covenant, nowSeconds = Math.floor(Date.now() / 1000)) {
  const rank = covenant?.placement_rank;
  const expiry = covenant?.placement_expires_at;
  return ACTIVE_PLACEMENT_RANKS.includes(rank)
    && Number.isSafeInteger(expiry) && expiry >= nowSeconds ? rank : 0;
}

// Sort key 0 = MAX, 1 = PRO, 2 = BUILDER, 3 = everyone else.
export function tierRankOf(covenant, nowSeconds = Math.floor(Date.now() / 1000)) {
  const rank = activePlacementRank(covenant, nowSeconds);
  if (rank === PLACEMENT_RANK.MAX) return 0;
  if (rank === PLACEMENT_RANK.PRO) return 1;
  if (rank === PLACEMENT_RANK.BUILDER) return 2;
  return 3;
}

// Kept for callers that still want the paid-window weight (MAX 100, PRO 50, BUILDER 10, else 0).
export function tierWeightOf(covenant, nowSeconds = Math.floor(Date.now() / 1000)) {
  return activePlacementRank(covenant, nowSeconds);
}

export function lockedKas(covenant, tvlOf) {
  const shown = Number(typeof tvlOf === 'function' ? tvlOf(covenant) : covenant?.tvl_kas ?? covenant?.amount_kaspa);
  if (Number.isFinite(shown)) return shown;
  const locked = Number(covenant?.tvl_kas ?? covenant?.current_balance_kas);
  return Number.isFinite(locked) ? locked : 0;
}

// Tier rank, then locked KAS, then newest. Two MAX rows use locked value
// before timestamp, so a newer small lock does not pass an older larger one.
export function sortExplorerCovenants(covenants, sortBy, tvlOf, nowSeconds = Math.floor(Date.now() / 1000)) {
  const rankOf = (c) => tierRankOf(c, nowSeconds);
  const timeOf = (c) => Number(c.timestamp) || 0;
  const amountOf = (c) => lockedKas(c, tvlOf);
  return [...covenants].sort((a, b) => {
    const rank = rankOf(a) - rankOf(b);
    if (rank) return rank;
    if (sortBy === 'oldest') {
      const time = timeOf(a) - timeOf(b);
      if (time) return time;
    }
    const tvl = amountOf(b) - amountOf(a);
    if (tvl) return tvl;
    const time = timeOf(b) - timeOf(a);
    if (time) return time;
    return String(a.tx_id || a.id || a.key || '').localeCompare(String(b.tx_id || b.id || b.key || ''));
  });
}
