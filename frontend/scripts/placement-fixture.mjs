// Synthetic paid-status responses. Only the matching creator and active
// mainnet window qualify for placement, just as in the served contract.
export function placementFixture(url, tier, now = Math.floor(Date.now() / 1000)) {
  const identity = {
    address: url.searchParams.get('address'),
    network: url.searchParams.get('network'),
    validity_secs: 7200,
  };
  if (!tier) return { ...identity, status: 'free', highest_tier: null };
  return {
    ...identity,
    status: 'active',
    highest_tier: tier,
    paid_at: now - 3600,
    expires_at: now + 3600,
    expires_in_secs: 3600,
    expires_at_iso: new Date((now + 3600) * 1000).toISOString(),
  };
}
