import { tierKeyFor, tierMarkFor } from '../lib/tierPalette.js';

// The creating wallet, and the live paid tier when that wallet's subscription
// is in force. A lapsed or unpaid wallet keeps the address and gets no tier word.
export default function EventCreatorMark({ address, tier, className = '', markClass, prominent = false }) {
  const raw = String(address || '').trim();
  if (!raw) return null;
  const key = tierKeyFor(tier);
  const paid = key === 'MAX' || key === 'PRO' || key === 'BUILDER';
  if (!paid) return null;
  const paint = typeof markClass === 'string' ? markClass : tierMarkFor(key);
  const size = prominent
    ? 'text-[12px] leading-none tracking-[0.18em]'
    : 'text-[10px] leading-4 tracking-[0.12em]';
  return (
    <span className={`inline-flex min-w-0 items-center ${className}`} title={raw}>
      <span className={`shrink-0 font-semibold ${size} ${paint}`}>{key}</span>
    </span>
  );
}
