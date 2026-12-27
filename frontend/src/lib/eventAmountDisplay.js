import { uint64 } from './exactUint.js';

export function unitAmount(value) {
  const count = uint64(value);
  return count === null ? null : uint64(count * 1000000n);
}

export function coinTotal(rows) {
  let total = 0n;
  for (const row of rows) {
    const value = uint64(row?.current_coin?.value_sompi);
    if (value === null) return null;
    total += value;
  }
  return uint64(total);
}

export function guessQuote(value, pips) {
  const n = uint64(value);
  if (n === null) return null;
  const places = pips ? 4 : 2;
  const digits = String(n).padStart(places + 1, '0');
  return digits.slice(0, -places) + '.' + digits.slice(-places);
}

// Only the drawing uses rounded shares. Amount labels retain every sompi.
export function sharePercent(value, total) {
  if (total === 0n) return 0;
  return Number((value * 100n + total / 2n) / total);
}
