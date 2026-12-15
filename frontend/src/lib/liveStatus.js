// Host-owned status colour. Open and Active are live facts from the lock,
// never a Studio accent the creator can restyle.

const OPEN = new Set(['open', 'active', 'open for tickets']);
const WAIT = new Set(['awaiting', 'awaiting resolution']);
const CLOSED = new Set(['closed', 'settled', 'spent', 'parked']);

export function liveStatusKey(status) {
  const raw = String(status || '').trim().toLowerCase();
  if (OPEN.has(raw)) return 'open';
  if (WAIT.has(raw)) return 'awaiting';
  if (CLOSED.has(raw)) return 'closed';
  return 'neutral';
}

export function liveStatusColor(status) {
  const key = liveStatusKey(status);
  if (key === 'open') return '#49EACB';
  if (key === 'awaiting') return '#E8AF34';
  return '#86868b';
}

export function isLiveStatusLabel(label) {
  return /^\s*status\s*$/i.test(String(label || ''));
}

export function isLiveStatusValue(value) {
  const raw = String(value || '').trim().toLowerCase();
  return OPEN.has(raw) || WAIT.has(raw) || CLOSED.has(raw) || raw === 'unverified';
}

export function liveStatusProps(label, value) {
  const text = String(value || '').trim();
  if (!isLiveStatusLabel(label) && !isLiveStatusValue(text)) return null;
  return {
    'data-live-status': liveStatusKey(text),
    style: { color: liveStatusColor(text) },
  };
}
