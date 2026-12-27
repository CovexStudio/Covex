import { uint64 } from '../lib/exactUint.js';

// The card shows the same figure as the event page: up to 3 decimals below 100 KAS, 1 from 100 and
// whole KAS from 1000, rounded on whole sompi so 0.475 stays 0.475 (toFixed(2) made it 0.47).
export function platformKas(sompi) {
  const s = uint64(sompi);
  if (s === null) return 'Balance unavailable';
  if (s > 0n && s < 100000n) return '0.' + String(s).padStart(8, '0').replace(/0+$/, '') + ' KAS';
  if (s >= 100000000000n) return ((s + 50000000n) / 100000000n).toLocaleString('en-US') + ' KAS';
  const d = s >= 10000000000n ? 1 : 3;
  const unit = 10n ** BigInt(8 - d);
  const v = (s + unit / 2n) / unit;
  const scale = 10n ** BigInt(d);
  const frac = String(v % scale).padStart(d, '0').replace(/0+$/, '');
  return String(v / scale) + (frac ? '.' + frac : '') + ' KAS';
}
