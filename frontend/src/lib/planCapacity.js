// Plan limits and inputs use decimal MB. Even a single byte can cross a plan boundary.
export const storagePlans = [
  { id: 'FREE', name: 'Free', bytes: 5_000_000, label: '5 MB', placement: 'Standard' },
  { id: 'BUILDER', name: 'Builder', bytes: 25_000_000, label: '25 MB', placement: 'Above Free' },
  { id: 'PRO', name: 'PRO', bytes: 125_000_000, label: '125 MB', placement: 'Above Builder' },
  { id: 'MAX', name: 'MAX', bytes: 500_000_000, label: '500 MB', placement: 'Above PRO' },
];

export function storageBytes(value) {
  const text = String(value).trim();
  if (!/^(?:\d{1,10}(?:[.,]\d{0,6})?|[.,]\d{1,6})$/.test(text)) return null;
  const [whole, fraction = ''] = text.split(/[.,]/);
  const bytes = Number(whole) * 1_000_000 + Number(fraction.padEnd(6, '0'));
  return Number.isSafeInteger(bytes) ? bytes : null;
}

export function storageMb(bytes) {
  return String(Math.floor(bytes / 1_000_000)) +
    (bytes % 1_000_000 ? '.' + String(bytes % 1_000_000).padStart(6, '0').replace(/0+$/, '') : '');
}

export function capacityPlan(bytes) {
  if (!Number.isSafeInteger(bytes) || bytes < 0) return null;
  const plan = storagePlans.find(p => bytes <= p.bytes);
  return plan ? {plan, overMaxBytes: 0} : {plan: null, overMaxBytes: bytes - storagePlans.at(-1).bytes};
}
