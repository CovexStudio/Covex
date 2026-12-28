import { keyHex } from './keyHex.js';

export function feeOwnerOf(kind, row) {
  const st = row?.state || {};
  const f = st.fields || {};
  return keyHex(st.owner_pk || f.owner_pk || row?.ctor_values?.init_owner);
}
/** A game of the event that still holds a live game, a locked amount or a fee not yet sent to the vault. */
export function stillOpen(row) {
  return !!row && row.current_coin?.unspent !== false && row.legacy !== true;
}
export function listingFor(listings, kind, tableHash) {
  const key = kind === 'chess' ? `chess:${String(tableHash || '').toLowerCase()}` : kind;
  return (listings || []).find((l) => l.kind === key) || null;
}
// KIP-9 storage mass (Beta rule, C = 10^12): the node refuses a spend over 500000, so a withdraw
// keeps the part that stays (and the part taken) large enough. Mirrors mass_safe_leave in the backend.
export const VAULT_NET_FEE_SOMPI = 2000000;
const SAFE_STORAGE_MASS = 450000;
export function kip9StorageMass(ins, outs) {
  const C = 1e12;
  if (!ins.length || outs.some((o) => !(o > 0))) return Infinity;
  const harm = outs.reduce((a, o) => a + Math.floor(C / o), 0);
  const relief = outs.length === 1 || ins.length === 1 || (outs.length === 2 && ins.length === 2)
    ? ins.reduce((a, i) => a + Math.floor(C / Math.max(1, i)), 0)
    : ins.length * Math.floor(C / Math.max(1, Math.floor(ins.reduce((a, i) => a + i, 0) / ins.length)));
  return Math.max(0, harm - relief);
}
/** The leave closest to `want` (at least ceil(total / 1000)) that the network accepts, or null. */
export function massSafeLeave(ins, want, fee = VAULT_NET_FEE_SOMPI) {
  const total = ins.reduce((a, i) => a + i, 0);
  const floor = Math.ceil(total / 1000);
  if (total <= fee + floor + 1) return null;
  const hiMax = total - fee - 1;
  const ok = (l) => l >= 1 && l <= hiMax && kip9StorageMass(ins, [l, total - fee - l]) <= SAFE_STORAGE_MASS;
  const w = Math.min(hiMax, Math.max(floor, Math.round(want)));
  if (ok(w)) return w;
  const mid = Math.min(hiMax, Math.max(floor, Math.floor((total - fee) / 2)));
  if (!ok(mid)) return null;
  let a = Math.min(w, mid); let b = Math.max(w, mid);
  if (w < mid) { while (a + 1 < b) { const m = a + Math.floor((b - a) / 2); if (ok(m)) b = m; else a = m; } return b; }
  while (a + 1 < b) { const m = a + Math.floor((b - a) / 2); if (ok(m)) a = m; else b = m; }
  return a;
}
export function vaultTakeBody(listing, utxos, { close = false, takeSompi = 0 } = {}) {
  const coins = (utxos || []).slice(0, 8).map((u) => ({ tx_id: u.tx_id, index: Number(u.index || 0), value_sompi: Number(u.value_sompi) }));
  const total = coins.reduce((a, c) => a + c.value_sompi, 0);
  const floor = Math.ceil(total / 1000);
  const body = { vault_hash_hex: listing.vault_hash_hex, coins, close };
  if (!close && takeSompi > 0) {
    const want = Math.max(floor, total - takeSompi);
    body.leave_sompi = massSafeLeave(coins.map((c) => c.value_sompi), want) ?? want;
  }
  return body;
}

/** The listing key of a kind (chess tables are chess:<template hash>). */
export function listingKey(kind, tableHash) {
  if (kind === 'guess_cent') return 'guess_pips';
  return kind === 'chess' ? `chess:${String(tableHash || '').toLowerCase()}` : kind;
}
