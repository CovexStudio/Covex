// childCoins.js: the unspent child coins the server counts for an event.
// GET /platform/projects/:id/instances answers them in a separate "children" field on reads with no
// contract filter: ticket stubs, entry deposits and other coins that carry the event's covenant id
// but are not coins Covex follows on their own. The server reads them from its own node, caches them
// and keeps the last good answer, so the figure does not flip. A server without the field gives 0n
// and no rows, which is today's figure.

import { uint64 } from '../exactUint.js';
import { readEventHoldings } from './eventCoins.js';
import { creatorBalanceFields } from './creatorEvents.js';

// The dashboard must not report a partial total when an output or the
// child scan is stale. Independent exit checks still run on their own.
export function observedBalance(response, project, now = Date.now()) {
  const holdings = readEventHoldings(response, now, project);
  if (!holdings.complete || holdings.coins.some(coin =>
    coin.project_id != null && coin.project_id !== project.id)) return null;
  return uint64(holdings.value);
}

/** Read the child subtotal after the full snapshot has passed readEventHoldings. */
export function childSompi(resp) {
  if (!resp || typeof resp !== 'object') return null;
  if (!('children' in resp)) return 0n;
  return resp.children?.complete === true ? uint64(resp.children.sompi) : null;
}

/** The child coins as coin rows (no contract, never a followed coin), for unfiltered coin reads. */
export function childRows(resp) {
  const list = (resp && resp.children && Array.isArray(resp.children.coins)) ? resp.children.coins : [];
  return list.map((c) => ({ covenant_id: null, contract: null, txid: String(c.txid || ''), index: Number(c.index || 0), address: c.address || '', value: c.value, unspent: true, child: true }));
}

/** A card row (creatorEventRow) with the child coins added to its locked figure. */
export function withChildSompi(row, extra) {
  if (!row) return row;
  const base = row.coinsUnread ? null : uint64(row.sompi);
  const child = uint64(extra);
  const total = base === null || child === null ? null : base + child;
  return { ...row, ...creatorBalanceFields(total) };
}
