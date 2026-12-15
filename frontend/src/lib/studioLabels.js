// Button label rules for Studio. Kept small so the block renderers can import it.
// Labels a button on a covenant page may never carry. Case and spacing do not matter.
export const BLOCKED_BUTTON_LABELS = Object.freeze([
  'sign and spend',
  'lock',
  'settle',
  'refund',
  'open event',
  'open pool',
  'spend this covenant',
  'continue to fund',
]);
const BLOCKED_WORDS = /\b(bet|bets|wager|odds|jackpot|gamble|casino|lottery|pot|gate|winner takes|open a prediction)\b/i;

/** { ok, label } for a usable button label, or { ok:false, reason }. */
export function validateButtonLabel(raw) {
  const label = String(raw ?? '').replace(/\s+/g, ' ').trim();
  if (!label) return { ok: false, reason: 'Give the button a label.' };
  if (label.length > 60) return { ok: false, reason: 'Keep the label under 60 characters.' };
  if (/[\u2013\u2014]/.test(label)) return { ok: false, reason: 'Use a plain hyphen or no dash in the label.' };
  if (BLOCKED_BUTTON_LABELS.includes(label.toLowerCase())) return { ok: false, reason: 'Covex does not use that label on a button. Pick a label that names the entry.' };
  if (BLOCKED_WORDS.test(label)) return { ok: false, reason: 'Pick a plain label that names what the entry does.' };
  return { ok: true, label };
}

