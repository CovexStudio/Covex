// removedPages.js (owner t273u, t277u). GET /api/explore/removed-pages is the server side list of
// pages Covex no longer shows: every covenant that is fully spent (Studio publishes included), and
// every page that is not a Studio publish once its coin is spent. The same answer carries honest
// notes for coins that are not Studio publishes and still hold KAS.
// Nothing is kept in storage, so a page that is spent drops out on the next visit.
import { useEffect, useState } from 'react';
import { apiUrl } from './apiBase.js';

const HEX = /^[0-9a-f]{64}$/;

export const bareId = (id) => String(id || '').trim().toLowerCase().split(':')[0];

/** { removed: Set of ids, notes: Map id prefix -> text } or null when the server did not answer. */
export function parseRemovedPages(body) {
  if (!body || body.success === false || !Array.isArray(body.removed)) return null;
  const removed = new Set();
  for (const row of body.removed) {
    const ids = Array.isArray(row?.ids) ? row.ids : [row?.id];
    for (const id of ids) {
      const b = bareId(id);
      if (HEX.test(b)) removed.add(b);
    }
  }
  const notes = [];
  for (const n of Array.isArray(body.notes) ? body.notes : []) {
    const b = bareId(n?.id);
    if (/^[0-9a-f]{8,64}$/.test(b) && typeof n?.note === 'string' && n.note.trim()) notes.push({ id: b, note: n.note.trim() });
  }
  return { removed, notes };
}

export function isRemovedPage(state, ids) {
  if (!state) return false;
  return (Array.isArray(ids) ? ids : [ids]).some((id) => state.removed.has(bareId(id)));
}

export function noteFor(state, ids) {
  if (!state) return '';
  for (const id of Array.isArray(ids) ? ids : [ids]) {
    const b = bareId(id);
    if (!b) continue;
    const hit = state.notes.find((n) => b.startsWith(n.id));
    if (hit) return hit.note;
  }
  return '';
}

let cached = null;
let cachedAt = 0;
let pending = null;
// Kept in memory for a short while only, so an event whose last coin is spent drops out by itself.
const FRESH_MS = 30000;

export function fetchRemovedPages() {
  if (cached && Date.now() - cachedAt < FRESH_MS) return Promise.resolve(cached);
  if (!pending) {
    pending = fetch(apiUrl('/explore/removed-pages'), { cache: 'no-store', headers: { accept: 'application/json' } })
      .then((r) => (r.ok ? r.json() : null))
      .then((b) => {
        const parsed = parseRemovedPages(b);
        if (parsed) { cached = parsed; cachedAt = Date.now(); }
        return parsed || cached;
      })
      .catch(() => null)
      .finally(() => { pending = null; });
  }
  return pending;
}

export function useRemovedPages() {
  const [state, setState] = useState(cached);
  useEffect(() => {
    let alive = true;
    const read = () => fetchRemovedPages().then((s) => { if (alive) setState(s); });
    read();
    const t = setInterval(() => { if (typeof document === 'undefined' || !document.hidden) read(); }, 60000);
    return () => { alive = false; clearInterval(t); };
  }, []);
  return state;
}
