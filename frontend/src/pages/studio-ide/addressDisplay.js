import { uint64 } from '../../lib/exactUint.js';

// A successful lookup can establish that we don't know the address yet.
// Only an observed address with an empty set of outputs establishes zero.
export function addressTotal(reading) {
  if (reading?.checked !== true || typeof reading.address !== 'string' ||
      !reading.address.trim() || !Array.isArray(reading.coins)) return null;
  let total = 0n;
  for (const output of reading.coins) {
    const amount = uint64(output?.sompi);
    if (amount === null) return null;
    total += amount;
  }
  return uint64(total);
}
