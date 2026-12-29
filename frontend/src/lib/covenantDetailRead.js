import { exploreMainnet, explorePageKey, exploreRowId, matchesExploreId } from './explorePageKey.js';
import { displayBalanceKas } from './covenantFunding.js';
import { readStudioConfigByAlias, studioConfigAliases } from './studioConfigAlias.js';

// Keep an explicit zero on navigation. A bare ID with independent index
// evidence may designate a nonzero deployment under its historical key.
export function indexedCovenantId(row, requested) {
  if (!row || !exploreMainnet(row.network)) return null;
  const tx = row.tx_id === undefined ? row.txid : row.tx_id;
  const point = explorePageKey(tx, row.outpoint_index);
  if (!point || (row.txid !== undefined && explorePageKey(row.txid, row.outpoint_index)?.key !== point.key)) return null;
  if (requested !== undefined && !matchesExploreId({ tx_id:tx, outpoint_index:row.outpoint_index }, requested)) return null;
  const explicit = point.explicit || row.outpoint_index !== undefined || requested?.includes(':');
  return explicit && point.key === point.hash ? point.hash + ':0' : point.key;
}

// Recovery may retry a compatible storage key. Compare the reply against
// the original request, even on the last candidate.
export function recoveryLookupId(reply, requested) {
  const row = reply?.covenant ?? reply;
  if (!requested || !row || [reply,row].some(r => r.success === false || r.ok === false ||
      r.error || !exploreMainnet(r.network))) return null;
  const address = row.p2sh_address || row.address;
  if (typeof address !== 'string' || !address.trim() ||
      (row.p2sh_address && row.address && row.p2sh_address !== row.address)) return null;
  return indexedCovenantId(row, requested);
}

export async function readIndexedStudioSettings(row, requested, read) {
  const id = indexedCovenantId(row, requested);
  if (!id) throw new Error('The requested output does not match the indexed page.');
  return readStudioConfigByAlias(id, read, studioConfigAliases([row]));
}

// Only a detail lookup can report a missing index record. A failed
// settings lookup must never be treated as evidence about the covenant.
export async function readCovenantDetail(response) {
  if (!response.ok) {
    const error = new Error('Could not read the covenant record.');
    error.httpStatus = response.status;
    throw error;
  }
  const body = await response.json();
  const record = body?.covenant;
  if (typeof record?.tx_id !== 'string' || !record.tx_id.trim() ||
      [body,record].some(row => row.success === false || row.ok === false || row.error || !exploreMainnet(row.network))) {
    throw new Error('The index returned an incomplete covenant record.');
  }
  return record;
}

// A historical bare link can resolve to a nonzero output. A later response
// must match both the original request and the specific output we opened.
export function refreshStudioFunding(current, incoming, requested) {
  if (!current) return current;
  if (!requested || !indexedCovenantId(incoming, requested) ||
      !indexedCovenantId(current, requested) || exploreRowId(current) !== exploreRowId(incoming)) {
    if (current.studioStale) return current;
    return { ...current, studioStale:true, lastKnownKas:displayBalanceKas(current),
      funding_state:'unverified', current_balance_kas:null, balance_checked_at:null };
  }
  return { ...current, ...refreshedFunding(incoming), studioStale:false, lastKnownKas:null };
}

export async function readStudioSettings(response) {
  const settings = response.ok && await response.json();
  if (settings?.success !== true || settings.config == null ||
      typeof settings.config !== 'object' || Array.isArray(settings.config)) {
    throw new Error('Could not read the page settings.');
  }
  return settings;
}

// The API reports these fields together. Applying only the amount leaves
// a previous "empty" or "unverified" flag attached to a refreshed balance.
export function refreshedFunding(record) {
  return {
    amount_kaspa: record.amount_kaspa,
    current_balance_kas: record.current_balance_kas,
    balance_checked_at: record.balance_checked_at,
    funding_state: record.funding_state,
    is_active: record.is_active,
    spendable: record.spendable,
    spent_tx_id: record.spent_tx_id,
    finality: record.finality,
    block_daa_score: record.block_daa_score,
    timestamp: record.timestamp,
    tx_count: record.tx_count,
  };
}

const kas = new Intl.NumberFormat(undefined, { maximumFractionDigits: 8 });
export function detailKas(value) {
  return value == null || value === '' || !Number.isFinite(Number(value)) ? 'N/A' : kas.format(value);
}
