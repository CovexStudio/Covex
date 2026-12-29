// A list row must name its creator before it can render as a card, because the
// house filter (lib/houseCovenants.js) reads the creator. Live list rows carry
// creator_addr. When a row comes without one, the creator is read from the
// covenant detail, one request at a time, and cached here. A row whose creator
// is still unknown stays hidden until the detail answers.
import { useEffect, useState } from 'react';
import { exploreRowId } from './explorePageKey.js';
import { listingReads } from './listingReads.js';

const cache = new Map();

function creatorKey(row) {
  return exploreRowId(row?.tx_id ? row : { ...row, tx_id:row?.id });
}

function ownCreator(row) {
  return String(row?.creator_address || row?.creator_addr || '').trim();
}

/** The creator address, '' when the detail names none, null while unknown. */
export function rowCreator(row) {
  const own = ownCreator(row);
  if (own) return own;
  const id = creatorKey(row);
  if (!id) return '';
  return cache.has(id) ? cache.get(id) : null;
}

export function creatorPending(row) {
  return rowCreator(row) === null;
}

export function withResolvedCreator(row) {
  if (!row || ownCreator(row)) return row;
  const found = rowCreator(row);
  return found ? { ...row, creator_addr: found } : row;
}

export function rememberCreator(row) {
  const id = creatorKey(row);
  if (id) cache.set(id, ownCreator(row));
}

export function clearCreatorCache() {
  cache.clear();
}

/** Resolve unknown creators one at a time. fetchDetail(id) returns the detail row or null. */
export async function resolveCreators(rows, fetchDetail, isStopped = () => false) {
  const ids = [...new Set((rows || []).filter(creatorPending).map(creatorKey))];
  let changed = 0;
  for (const id of ids) {
    if (isStopped()) break;
    if (cache.has(id)) continue;
    let detail;
    try {
      detail = await fetchDetail(id);
    } catch {
      detail = null;
    }
    if (isStopped()) break;
    if (!detail || (detail.tx_id !== undefined && creatorKey(detail) !== id)) continue;
    cache.set(id, ownCreator(detail));
    changed += 1;
  }
  return changed;
}

/** Re-render once per resolved batch. Returns a version number for memo deps. */
export function useCreatorResolution(rows, fetchDetail) {
  const [version, setVersion] = useState(0);
  const key = (rows || []).filter(creatorPending).map(creatorKey).sort().join(',');
  useEffect(() => {
    if (!key) return undefined;
    const pending = key.split(',').map((tx_id) => ({ tx_id }));
    return listingReads(async signal => {
      const n = await resolveCreators(pending, id => fetchDetail(id, signal), () => signal.aborted);
      if (!signal.aborted && n) setVersion(v => v + 1);
    });
    // fetchDetail is stable per page; the key carries the rows.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return version;
}
