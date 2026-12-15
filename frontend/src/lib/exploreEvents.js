// Explore v4 (covexbot 2026-11-30, owner t23u, t26u): the Explore grid lists a
// published covenant only when GET /api/explore/events names it. That endpoint is
// the server side allowlist (Cache-Control: no-store): a deploy-record covenant
// with a TERMINAL page published by its deployer, test wallet events included.
// The client checks in exploreAllowlist.js stay as a second fence.
//
// Every read asks for a fresh answer (cache: no-store) and nothing is kept in
// localStorage or sessionStorage, so each visit shows the latest form.
import { useCallback, useEffect, useState } from 'react';
import { apiUrl } from './apiBase';
import { pacedFetch } from './edgeReadPace.js';

const bare = (id) => String(id || '').trim().toLowerCase().split(':')[0];

export function exploreEventIds(body) {
  if (!body || body.success === false || !Array.isArray(body.events)) return null;
  const ids = new Set();
  for (const row of body.events) {
    const id = bare(row?.tx_id);
    if (/^[0-9a-f]{64}$/.test(id)) ids.add(id);
  }
  return ids;
}

export function exploreEventListed(ids, txId) {
  if (!ids) return false;
  return ids.has(bare(txId));
}

export function useExploreEvents() {
  const [state, setState] = useState({ loading: true, ids: null, error: '' });
  const load = useCallback(async (signal) => {
    try {
      const res = await pacedFetch(apiUrl('/explore/events'), { signal, cache: 'no-store', headers: { accept: 'application/json' } }, { priority: 0, timeoutMs: 8000 });
      const body = await res.json().catch(() => null);
      const ids = res.ok ? exploreEventIds(body) : null;
      setState((s) => ({ loading: false, ids: ids || s.ids, error: ids ? '' : 'explore list did not answer' }));
    } catch (err) {
      if (err?.name === 'AbortError' && signal?.aborted) return;
      setState((s) => ({ loading: false, ids: s.ids, error: 'explore list did not answer' }));
    }
  }, []);
  useEffect(() => {
    const ctrl = new AbortController();
    load(ctrl.signal);
    const t = setInterval(() => load(ctrl.signal), 30000);
    return () => { ctrl.abort(); clearInterval(t); };
  }, [load]);
  return state;
}
