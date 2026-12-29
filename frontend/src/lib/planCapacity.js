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

// Never round a measurement up to a plan boundary or round a deficit down.
export function formatDecimalBytes(bytes) {
  if (!Number.isSafeInteger(bytes) || bytes < 0) return 'Unavailable';
  if (bytes >= 1_000_000) return `${storageMb(bytes)} MB`;
  return bytes === 1 ? '1 byte' : `${bytes.toLocaleString()} bytes`;
}

// The storage API reports live assets separately from bytes reserved by
// in-flight uploads. Only a snapshot for this wallet can fill in the estimate.
export function walletCapacity(data, address) {
  if (data?.ok !== true || !address || data.address !== address || data.network !== 'mainnet') return null;
  const { used_bytes: used, reserved_bytes: reserved, quota_bytes: quota } = data;
  const plan = storagePlans.find(p => p.id === data.tier);
  if (!plan || plan.bytes !== quota || ![used, reserved].every(n => Number.isSafeInteger(n) && n >= 0)) return null;
  const committed = used + reserved;
  if (!Number.isSafeInteger(committed)) return null;
  return { ...data, committed };
}

export function capacityPlan(bytes) {
  if (!Number.isSafeInteger(bytes) || bytes < 0) return null;
  const plan = storagePlans.find(p => bytes <= p.bytes);
  return plan ? {plan, overMaxBytes: 0} : {plan: null, overMaxBytes: bytes - storagePlans.at(-1).bytes};
}

/**
 * Exact byte size of one Studio file entry. Studio keeps text files as { text },
 * binary assets as { bytes } (Uint8Array), and upload bundles as raw bytes or strings.
 */
export function entryByteLength(v) {
  if (v == null) return 0;
  if (typeof v === 'string') return new TextEncoder().encode(v).byteLength;
  if (v instanceof ArrayBuffer) return v.byteLength;
  if (ArrayBuffer.isView(v)) return v.byteLength;
  if (typeof Blob !== 'undefined' && v instanceof Blob) return v.size;
  if (typeof v === 'object') {
    if (v.bytes != null && v.bytes !== v) return entryByteLength(v.bytes);
    if (typeof v.text === 'string') return new TextEncoder().encode(v.text).byteLength;
    if (Number.isFinite(Number(v.size)) && Number(v.size) > 0) return Number(v.size);
  }
  return 0;
}

/**
 * Bytes the current Studio draft would store: every site file plus the chosen cover.
 * Never throws on missing files or a missing cover.
 */
export function draftStorageBytes(files, cover = null) {
  let total = 0;
  const values = files && typeof files === 'object' ? Object.values(files) : [];
  for (const v of values) total += entryByteLength(v);
  if (cover && !cover.removed && !cover.problem) total += entryByteLength(cover);
  return total;
}
