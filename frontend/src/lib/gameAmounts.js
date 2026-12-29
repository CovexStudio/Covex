// Shared by the directory and the game routes. Keep this module independent
// of event creation, wallet adapters and spending code.
import { uint64 } from './exactUint.js';

export const DAY_DAA = 864000;

/** The board shows either one opening deposit or the combined value of both seats. */
export function chessDepositLabel(value, opening) {
  const deposit = uint64(value);
  const amount = deposit && kasText(opening ? deposit : deposit * 2n);
  if (!amount) return 'Deposit unavailable';
  return (opening ? 'Opening deposit ' : 'Combined deposits ') + amount;
}

/** "2%" for 200 bps, "0.5%" for 50, "" when unknown. */
export function feePercent(bps) {
  const n = Number(bps);
  if (!Number.isFinite(n) || n < 0 || n > 5000 || !Number.isInteger(n)) return '';
  const pct = n / 100;
  return `${Number.isInteger(pct) ? pct : pct.toFixed(2).replace(/0+$/, '').replace(/\.$/, '')}%`;
}

export function kasText(sompi) {
  const n = uint64(sompi);
  if (n === null) return '';
  const whole = (n / 100000000n).toLocaleString('en-US');
  const frac = String(n % 100000000n).padStart(8, '0').replace(/0+$/, '');
  return whole + (frac ? '.' + frac : '') + ' KAS';
}

/** KAS text to sompi (integer), or null. */
export function kasToSompi(text) {
  const t = String(text ?? '').trim();
  if (!/^\d{1,9}(\.\d{1,8})?$/.test(t)) return null;
  const [w, f = ''] = t.split('.');
  const s = BigInt(w) * 100000000n + BigInt((f + '00000000').slice(0, 8));
  return s > 0n && s <= 9007199254740991n ? Number(s) : null;
}
