// A claim names a lock. A funded workspace must also name one specific output.
const HEX64 = /^[0-9a-f]{64}$/i;
export function claimPoint(coin) {
  const tx = coin?.tx_id ?? coin?.txid;
  const index = coin?.index ?? coin?.outpoint_index;
  if (typeof tx !== 'string' || !HEX64.test(tx) ||
      !Number.isSafeInteger(index) || index < 0 || index > 0xffffffff ||
      ('tx_id' in coin && coin.tx_id !== tx) || ('txid' in coin && coin.txid !== tx) ||
      ('index' in coin && coin.index !== index) ||
      ('outpoint_index' in coin && coin.outpoint_index !== index)) return null;
  return { tx_id: tx.toLowerCase(), index };
}

function valueOf(coin) {
  const value = coin?.value_sompi;
  if (Number.isSafeInteger(value) && value > 0) return String(value);
  return typeof value === 'string' && /^[1-9]\d{0,19}$/.test(value) && BigInt(value) <= 0xffffffffffffffffn
    ? value : null;
}

function same(a, b) {
  return a && b && a.tx_id === b.tx_id && a.index === b.index;
}

export function claimOutput(body, claim) {
  const status = body?.live_status;
  if (body?.ok === false || body?.node_error != null ||
      (status != null && !['address', 'lineage', 'node'].includes(status)) ||
      (body?.covenant_id != null && claim.covenant_id != null && body.covenant_id !== claim.covenant_id)) return null;
  const cid = body?.covenant_id ?? claim.covenant_id;
  if ((cid && !HEX64.test(cid)) || (status === 'address' && cid) ||
      ((status === 'lineage' || status === 'node') && !cid)) return null;
  const coins = body?.coins;
  if (!Array.isArray(coins) || !coins.length) return null;
  const latest = claimPoint(claim.latest_coin);
  // Older single-coin replies can predate the status field and report a
  // successor. Current replies must also match the independent lineage read.
  const recorded = latest ?? claimPoint(claim.coin_at_claim);
  const target = status === 'node' || status === 'lineage' ? latest
    : !status && coins.length === 1 ? claimPoint(coins[0]) : recorded ?? (coins.length === 1 && claimPoint(coins[0]));
  if (!target || (claim.latest_coin != null && !latest)) return null;
  const seen = new Set();
  let selected = null;
  let total = 0n;
  for (const row of coins) {
    const point = claimPoint(row);
    const value = valueOf(row);
    if (!point || !value) return null;
    const key = point.tx_id + ':' + point.index;
    if (seen.has(key)) return null;
    seen.add(key);
    total += BigInt(value);
    if (!same(point, target)) continue;
    if (row.covenant_id && row.covenant_id !== cid) return null;
    for (const past of [claim.latest_coin, claim.coin_at_claim]) {
      if (same(claimPoint(past), point) && past.value_sompi != null && valueOf(past) !== value) return null;
    }
    selected = { ...point, value_sompi: value };
  }
  if (body.balance_sompi != null && valueOf({ value_sompi: body.balance_sompi }) !== String(total)) return null;
  return selected;
}
