import { safeUint, uint64 } from './exactUint.js';
import { exactKasFromSompi } from './deployQuote.js';

/** Relative timelocks start at the selected outpoint. A different coin
 * at the same address may have been accepted much earlier. */
export function outpointDaa(rows, reference, outputIndex) {
  const [id, suffix, ...extra] = String(reference || '').toLowerCase().split(':');
  if (extra.length || !/^[0-9a-f]{64}$/.test(id) || /^0+$/.test(id) || !Array.isArray(rows)) return null;
  const index = safeUint(outputIndex ?? suffix ?? 0);
  if (index === null || index > 0xffffffff || (suffix != null && safeUint(suffix) !== index)) return null;
  const match = rows.filter(row => row?.txid?.toLowerCase?.() === id && safeUint(row.index) === index);
  if (match.length !== 1) return null;
  const [coin] = match;
  if (coin.reorged || coin.pending || !uint64(coin.amountSompi)) return null;
  return safeUint(coin.daaScore) || null;
}

/** Amounts retained in integer sompi. Only convert for existing numeric view props. */
export function observedBalance(sompi) {
  const value = safeUint(sompi);
  if (value === null) return { status: 'unavailable' };
  const display = exactKasFromSompi(value).replace(/0+$/, '').replace(/\.$/, '');
  return { status: 'ok', sompi: value, kas: Number(display), display };
}
