// Spend rules the refreshing lock and the pay list bake into the redeem script.
// A normal "pay this wallet, and raise the fee if the node asks" spend is rejected
// by those scripts. The fee is the number after the colon. The refreshing lock can
// pay only its own address. The pay list can pay only a key it already names.

const FEE_MIN = 10_000;
const FEE_MAX = 10_000_000;

export function bakedFeeSompi(redeemKind) {
  const raw = String(redeemKind || '');
  const colon = raw.indexOf(':');
  if (colon < 1) return null;
  const base = raw.slice(0, colon).toLowerCase();
  if (base !== 'keep' && base !== 'whitelist') return null;
  if (raw.slice(colon + 1).includes(':')) return null;
  const fee = Number(raw.slice(colon + 1));
  if (!Number.isSafeInteger(fee) || fee < FEE_MIN || fee > FEE_MAX) return null;
  return fee;
}

/** 32-byte keys this pay-list script accepts as its one output. */
export function listedPayKeys(redeemHex) {
  const h = String(redeemHex || '').toLowerCase().replace(/[^0-9a-f]/g, '');
  const keys = [];
  const mark = '24000020';
  let from = 0;
  while (from < h.length) {
    const at = h.indexOf(mark, from);
    if (at < 0) break;
    if (at % 2 === 0) {
      const key = h.slice(at + mark.length, at + mark.length + 64);
      const tail = h.slice(at + mark.length + 64, at + mark.length + 66);
      if (key.length === 64 && tail === 'ac' && !keys.includes(key)) keys.push(key);
    }
    from = at + 2;
  }
  return keys;
}
