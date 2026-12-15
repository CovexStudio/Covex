const LS = 'kaspa-chess-event.v1';

export function loadLocal(id) {
  try {
    const all = JSON.parse(localStorage.getItem(LS) || '{}');
    return id ? all[id] || null : all;
  } catch {
    return id ? null : {};
  }
}

export function saveLocal(row) {
  const all = loadLocal() || {};
  all[row.potId] = row;
  localStorage.setItem(LS, JSON.stringify(all));
  return row;
}

function isEventRow(row, potId) {
  if (!row || typeof row !== 'object') return false;
  if (row.kind && row.kind !== 'kaspa-chess-event') return false;
  if (potId && row.potId && String(row.potId).toLowerCase() !== String(potId).toLowerCase()) return false;
  if (row.hostTx && !row.log && !row.potId) return false;
  return !!(row.potId || row.log);
}

export async function fetchMatch(potId) {
  const local = loadLocal(potId);
  try {
    const r = await fetch(`/chess-event/${encodeURIComponent(potId)}`, { cache: 'no-store' });
    if (!r.ok) return local;
    const d = await r.json();
    const row = d.match || null;
    if (!isEventRow(row, potId)) return local;
    const localPlies = (local && local.log && local.log.plies) || [];
    const remotePlies = (row.log && row.log.plies) || [];
    if (local && localPlies.length > remotePlies.length) return local;
    saveLocal(row);
    return row;
  } catch {
    return local;
  }
}

export async function publishMatch(row) {
  saveLocal(row);
  try {
    const r = await fetch(`/chess-event/${encodeURIComponent(row.potId)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(row),
    });
    const d = await r.json().catch(() => ({}));
    if (d.match) saveLocal(d.match);
    return d.match || row;
  } catch {
    return row;
  }
}
