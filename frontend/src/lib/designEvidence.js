// These read-only values come from the renderer, never from a design, a
// creator frame, a selected scenario, or the user's wallet. Nothing here
// chooses a spending input, grants permissions, or establishes finality.
import { p2shAddressOf, scriptHashOf } from './claim/claimModel.js';
import { sompiText } from './coinMerge.js';

export const EVIDENCE_LIFETIME = 60000;
const HEX64 = /^[0-9a-f]{64}$/;
const isId = value => typeof value === 'string' && HEX64.test(value);
const U64 = (1n << 64n) - 1n;

function unsigned(value) {
  // Native JSON numbers may already be rounded. Never repair lost precision.
  if (Number.isSafeInteger(value) && value >= 0) return BigInt(value);
  if (typeof value !== 'string' || !/^(?:0|[1-9]\d{0,19})$/.test(value)) return null;
  const n = BigInt(value);
  return n <= U64 ? n : null;
}

function output(row) {
  if (!isId(row?.tx_id) || !Number.isSafeInteger(row.index) || row.index < 0 || row.index > 0xffffffff) return null;
  const value = unsigned(row.value_sompi);
  if (!value) return null;
  return { outpoint: row.tx_id + ':' + row.index, value, amount: sompiText(value) + ' KAS' };
}

export function previewScript(hex) {
  if (typeof hex !== 'string' || !hex.length || hex.length > 2000000 ||
      hex.length % 2 || !/^[a-f0-9]+$/i.test(hex)) return null;
  return { hash: scriptHashOf(hex), bytes: hex.length / 2 };
}

function identity(hash, address, hex) {
  if (!isId(hash) || address !== p2shAddressOf(hash)) return null;
  const script = previewScript(hex);
  return script?.hash === hash ? { ...script, address } : null;
}

export function claimRouteMatches(route, data) {
  const claim = data?.claim;
  return isId(route) && data?.ok === true && !data.error && isId(data.key) &&
    (data.network === undefined || data.network === 'mainnet') &&
    isId(claim?.script_hash) && (claim.network === undefined || claim.network === 'mainnet') &&
    (claim.covenant_id ?? null) === (data.covenant_id ?? null) &&
    (data.covenant_id == null || isId(data.covenant_id)) &&
    [data.key, data.covenant_id, data.latest_script_hash].includes(route);
}

export function claimEvidence({ route, data, redeem, receivedAt, now }) {
  const noMatch = { issue: 'The claim and its script could not be matched.' };
  if (!claimRouteMatches(route, data)) return noMatch;
  const c = data.claim;
  const original = identity(c.script_hash, c.address, c.redeem_hex);
  if (!original) return noMatch;
  const recorded = output(c.coin_at_claim);
  const at = c.claimed_at;
  const record = recorded && Number.isSafeInteger(at) && at > 0 && at * 1000 <= now
    ? { ...recorded, at: at * 1000, address: original.address } : null;
  const missing = issue => ({ record, issue });
  if (!Number.isSafeInteger(receivedAt) || receivedAt <= 0 || !Number.isSafeInteger(now) ||
      now < receivedAt || now - receivedAt >= EVIDENCE_LIFETIME) {
    return missing('The reading expired. Wait for a fresh update.');
  }
  if (data.node_error !== null || !['address', 'lineage', 'node'].includes(data.live_status)) {
    return missing('No current address reading is available.');
  }
  const current = identity(data.latest_script_hash, data.latest_address, redeem);
  if (!current || (c.latest_script_hash && c.latest_script_hash !== current.hash) ||
      (c.latest_address && c.latest_address !== current.address) ||
      (data.latest_script_hex && data.latest_script_hex !== redeem) ||
      (data.live_status === 'address' && (data.covenant_id || original.hash !== current.hash)) ||
      (data.live_status !== 'address' && !data.covenant_id)) {
    return missing(noMatch.issue);
  }
  const unavailable = { record, current, receivedAt, issue: 'The output list and balance could not be reconciled.' };
  if (!Array.isArray(data.coins) || data.coins.length > 16384) return unavailable;
  const seen = new Set();
  const rows = [];
  let total = 0n;
  for (const raw of data.coins) {
    const coin = output(raw);
    if (!coin || seen.has(coin.outpoint)) return unavailable;
    seen.add(coin.outpoint);
    rows.push(coin);
    total += coin.value;
  }
  if (total !== unsigned(data.balance_sompi)) return unavailable;
  // A stateful claim follows a specific outpoint. Recheck the second
  // (address-wide) node read so a mid-request move cannot look like zero.
  if (data.covenant_id) {
    const coin = c.latest_coin;
    if (!isId(coin?.tx_id) || !Number.isSafeInteger(coin.index) ||
        !seen.has(coin.tx_id + ':' + coin.index)) return unavailable;
  }
  return { record, current, receivedAt, rows, amount: sompiText(total) + ' KAS' };
}
