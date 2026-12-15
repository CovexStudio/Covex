// Runtime stream increment 2: the full on-chain history of one event, read from the Covex index
// (backend site_history.rs). The page answers history.list, history.stats and history.leaderboard
// for the event's site and for Studio's preview. Everything here is information for visitors only.
import { apiUrl } from '../apiBase.js';

export const HISTORY_NOTE = 'Information for visitors only. It never settles the covenant.';
export const BOARD_MEASURES = Object.freeze(['received', 'deposited', 'moves', 'spent']);
export const HISTORY_KINDS = Object.freeze(['start', 'move', 'end']);
export const EMPTY_STATE = Object.freeze({ indexed: 0, indexing: false, waiting: 0, capped: false });

const ID = /^[0-9a-f]{64}$/;

async function defaultFetchJson(url) {
  const r = await fetch(url, { headers: { accept: 'application/json' } });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `The history read failed (${r.status}).`);
  return j;
}

/** The address of one history read. Unknown options are dropped. */
export function historyUrl(id, kind, p = {}) {
  const key = String(id || '').toLowerCase();
  if (!ID.test(key)) return '';
  const q = new URLSearchParams();
  if (kind === 'list') {
    if (p.limit) q.set('limit', String(Math.min(200, Math.max(1, Number(p.limit) || 50))));
    if (typeof p.before === 'string' && /^\d+-[0-9a-f]{64}$/.test(p.before)) q.set('before', p.before);
    if (typeof p.address === 'string' && p.address.length && p.address.length < 100) q.set('address', p.address);
    if (HISTORY_KINDS.includes(p.kind)) q.set('kind', p.kind);
  } else if (kind === 'leaderboard') {
    q.set('by', BOARD_MEASURES.includes(p.by) ? p.by : 'received');
    if (p.limit) q.set('limit', String(Math.min(100, Math.max(1, Number(p.limit) || 10))));
    if (Number.isFinite(Number(p.since)) && p.since) q.set('since', String(Math.floor(Number(p.since))));
    if (Number.isFinite(Number(p.until)) && p.until) q.set('until', String(Math.floor(Number(p.until))));
  }
  const path = kind === 'list' ? '' : `/${kind}`;
  const qs = q.toString();
  return apiUrl(`/site-history/${key}${path}${qs ? `?${qs}` : ''}`);
}

/** Bridge handlers. A draft with no event id yet answers empty lists, never an error. */
export function historyHandlers({ eventId = '', fetchJson = defaultFetchJson } = {}) {
  const empty = (extra) => ({ event: eventId || '', note: HISTORY_NOTE, state: EMPTY_STATE, ...extra });
  const get = async (kind, p) => {
    const url = historyUrl(eventId, kind, p);
    if (!url) return null;
    return fetchJson(url);
  };
  return {
    'history.list': async (p = {}) => (await get('list', p)) || empty({ total: 0, items: [], next: null }),
    'history.stats': async () => (await get('stats')) || empty({ stats: { txs: 0, players: 0, deposited: '0', received: '0', per_day: [] } }),
    'history.leaderboard': async (p = {}) => (await get('leaderboard', p)) || empty({ by: BOARD_MEASURES.includes(p.by) ? p.by : 'received', rows: [] }),
  };
}
