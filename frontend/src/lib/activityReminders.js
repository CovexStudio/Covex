import { sha256Hex } from './platform/codec.js';

// The caller has verified the canonical unsigned spend and the existing signatures.
// Never include the address, transaction ID or signer key in a system notification.
const digest = value => sha256Hex(new TextEncoder().encode(JSON.stringify(value)));
export function reviewKey(signer, spend, slots) {
  const keys = new Set(slots.map(slot => {
    const input = spend.u.tx.inputs[slot.input];
    return input.transactionId.toLowerCase() + ':' + input.index;
  }));
  return digest(['mainnet', signer, [...keys].sort(), 'review', spend.id,
    slots.every(slot => slot.optional) ? 'optional' : 'required', 'expiring']);
}

export function alertsDue(rows, now, minutes) {
  if (![5,15,30,60].includes(minutes)) return [];
  const seen = new Set();
  return rows.filter(row => {
    if (!/^[0-9a-f]{64}$/.test(row.reminderKey) || seen.has(row.reminderKey) ||
        !Number.isSafeInteger(row.expiry) || row.expiry <= now || row.expiry > now + minutes * 60000) return false;
    seen.add(row.reminderKey);
    return true;
  });
}

// Persist only expiry and a one-way reference. Limit retention and tolerate blocked storage.
export function reminderLog(host = globalThis) {
  const key = 'covex.review-alerts.v1';
  const fallback = new Map();
  function read(now) {
    let entries;
    try {
      const raw = host.localStorage.getItem(key);
      entries = raw?.length < 32768 ? JSON.parse(raw) : [];
    } catch { entries = []; }
    const result = new Map();
    for (const pair of [...(Array.isArray(entries) ? entries : []), ...fallback]) {
      if (!Array.isArray(pair)) continue;
      const [id, item] = pair;
      if (!/^[0-9a-f]{64}$/.test(id) || !Number.isSafeInteger(item?.until) ||
          item.until <= now || item.until > now + 8 * 86400000) continue;
      const prior = result.get(id);
      result.set(id, { until:item.until, dismissed:prior?.dismissed || item.dismissed === true,
        notified:prior?.notified || item.notified === true });
    }
    return result;
  }
  function mark(row, field, now) {
    const seen = read(now);
    const item = {...seen.get(row.reminderKey), until:row.expiry, [field]:true};
    seen.set(row.reminderKey, item);
    fallback.set(row.reminderKey, item);
    for (const id of fallback.keys()) if (!seen.has(id) || fallback.size > 128) fallback.delete(id);
    try { host.localStorage.setItem(key, JSON.stringify([...seen].slice(-128))); }
    catch { /* Keep this view usable. */ }
  }
  return {
    active(rows, now) {
      const seen = read(now);
      return rows.filter(row => !seen.get(row.reminderKey)?.dismissed);
    },
    dismiss(row, now) { mark(row, 'dismissed', now); },
    notify(row, now) {
      const seen = read(now).get(row.reminderKey);
      if (seen?.dismissed || seen?.notified || row.expiry <= now || host.document?.visibilityState !== 'visible') return;
      try {
        if (host.Notification?.permission !== 'granted') return false;
        new host.Notification('Covex', {body:'Open My activity to review a pending request.', tag:'covex-review'});
        mark(row, 'notified', now);
        return true;
      } catch { return false; }
    },
  };
}

export async function requestAlerts(host = globalThis) {
  try {
    const api = host.Notification;
    if (!api?.requestPermission) return 'unavailable';
    if (api.permission === 'default') return await api.requestPermission() === 'granted' ? 'granted' : 'denied';
    return api.permission === 'granted' ? 'granted' : 'denied';
  } catch { return 'unavailable'; }
}
