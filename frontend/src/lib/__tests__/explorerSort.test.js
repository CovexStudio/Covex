import { describe, expect, it } from 'vitest';
import { sortExplorerCovenants, tierRankOf } from '../explorerSort.js';

const now = 1_000_000;

function row(tx, rank, amount, timestamp) {
  return {
    tx_id: tx,
    amount_kaspa: amount,
    tvl_kas: amount,
    timestamp,
    placement_rank: rank,
    placement_expires_at: rank ? now + 10 : 0,
  };
}

describe('explorer rank', () => {
  it('orders MAX, then PRO, then BUILDER, then everyone else', () => {
    const rows = [
      row('free', 0, 99, 9),
      row('builder', 10, 80, 1),
      row('pro', 50, 1, 1),
      row('max', 100, 1, 1),
    ];
    expect(sortExplorerCovenants(rows, 'tier', (c) => c.tvl_kas, now).map((c) => c.tx_id))
      .toEqual(['max', 'pro', 'builder', 'free']);
    expect(rows.map((c) => tierRankOf(c, now))).toEqual([3, 2, 1, 0]);
  });

  it('keeps MAX ahead of a richer PRO, and PRO ahead of a richer unpaid row', () => {
    const rows = [
      row('pro-rich', 50, 900, 1),
      row('max-small', 100, 1, 1),
      row('free-richer', 0, 5000, 1),
    ];
    expect(sortExplorerCovenants(rows, 'tier', (c) => c.tvl_kas, now).map((c) => c.tx_id))
      .toEqual(['max-small', 'pro-rich', 'free-richer']);
  });

  it('when both are MAX, locked value beats a newer timestamp', () => {
    const rows = [
      row('new-small', 100, 1, 900),
      row('old-large', 100, 40, 100),
    ];
    expect(sortExplorerCovenants(rows, 'newest', (c) => c.tvl_kas, now).map((c) => c.tx_id))
      .toEqual(['old-large', 'new-small']);
    expect(sortExplorerCovenants(rows, 'tier', (c) => c.tvl_kas, now).map((c) => c.tx_id))
      .toEqual(['old-large', 'new-small']);
  });

  it('ignores a stored MAX word when no paid window is attached', () => {
    const rows = [
      { tx_id: 'explorer-rich', tier: 'EXPLORER', amount_kaspa: 3, current_balance_kas: 3, tvl_kas: 3, timestamp: 900 },
      { tx_id: 'max-smaller', tier: 'MAX', verified_tier: 'MAX', amount_kaspa: 2, current_balance_kas: 2, tvl_kas: 2, timestamp: 100 },
    ];
    expect(sortExplorerCovenants(rows, 'tier', (c) => c.tvl_kas, now).map((c) => c.tx_id))
      .toEqual(['explorer-rich', 'max-smaller']);
  });

  it('when both are MAX and the lock is equal, newest comes first', () => {
    const rows = [
      row('older', 100, 5, 100),
      row('newer', 100, 5, 900),
    ];
    expect(sortExplorerCovenants(rows, 'tier', (c) => c.tvl_kas, now).map((c) => c.tx_id))
      .toEqual(['newer', 'older']);
  });

  it('keeps a small BUILDER ahead of a richer unpaid row, and below a poorer PRO', () => {
    const rows = [
      row('builder-small', 10, 2, 9),
      row('free-large', 0, 40, 1),
      row('pro-small', 50, 1, 1),
    ];
    expect(sortExplorerCovenants(rows, 'tier', (c) => c.tvl_kas, now).map((c) => c.tx_id))
      .toEqual(['pro-small', 'builder-small', 'free-large']);
  });
});

it('refuses the old age override even when both coins have the same tier',()=>{
  const rows=[row('old',100,1,1),row('new',100,2,2)];
  for(const mode of ['oldest','name','recent','tvl']) {
    expect(sortExplorerCovenants(rows,mode,c=>c.tvl_kas,now).map(c=>c.tx_id)).toEqual(['new','old']);
  }
});
