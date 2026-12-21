// Display integers exactly. A rounded JSON number cannot be recovered with BigInt.
export function unsignedEventInteger(value) {
  if (typeof value === 'number' && !Number.isSafeInteger(value)) return null;
  if (!['bigint', 'number', 'string'].includes(typeof value) || !/^\d{1,20}$/.test(String(value))) return null;
  const n = BigInt(value);
  return n <= 0xffffffffffffffffn ? n : null;
}

export function priceTextE8(value, minDecimals = 0) {
  const n = unsignedEventInteger(value);
  if (n === null) return '';
  const fraction = String(n % 100000000n).padStart(8, '0').replace(/0+$/, '').padEnd(minDecimals, '0');
  return String(n / 100000000n) + (fraction ? '.' + fraction : '');
}

// Keep seconds on exact Unix deadlines. Estimated DAA times are minute precision.
export function eventUtc(seconds) {
  const s = unsignedEventInteger(seconds);
  if (!s || s > 253402300799n) return '';
  return new Date(Number(s) * 1000).toISOString().slice(0, 19).replace('T', ' ') + ' UTC';
}
