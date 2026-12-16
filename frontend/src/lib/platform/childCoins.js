// childCoins.js: the unspent child coins the server counts for an event.
// GET /platform/projects/:id/instances answers them in a separate "children" field on reads with no
// contract filter: ticket stubs, entry deposits and other coins that carry the event's covenant id
// but are not coins Covex follows on their own. The server reads them from its own node, caches them
// and keeps the last good answer, so the figure does not flip. A server without the field gives 0n
// and no rows, which is today's figure.

/** Sompi in the event's unspent child coins, from a full instances answer. */
export function childSompi(resp) {
  try {
    const s = resp && resp.children && resp.children.sompi;
    return s ? BigInt(s) : 0n;
  } catch { return 0n; }
}

/** The child coins as coin rows (no contract, never a followed coin), for unfiltered coin reads. */
export function childRows(resp) {
  const list = (resp && resp.children && Array.isArray(resp.children.coins)) ? resp.children.coins : [];
  return list.map((c) => ({ covenant_id: null, contract: null, txid: String(c.txid || ''), index: Number(c.index || 0), address: c.address || '', value: c.value, unspent: true, child: true }));
}

/** A card row (creatorEventRow) with the child coins added to its locked figure. */
export function withChildSompi(row, extra) {
  if (!row || !extra) return row;
  const sompi = BigInt(row.sompi || 0) + extra;
  return { ...row, sompi: Number(sompi), tvl_kas: Number(sompi) / 1e8 };
}
