// Explore v4 ( 2026-11-30): the Explore grid lists a
// published covenant only when GET /api/explore/events names it. That endpoint is
// the server side allowlist (Cache-Control: no-store): a deploy-record covenant
// with a TERMINAL page published by its deployer, test wallet events included.
// The client checks in exploreAllowlist.js stay as a second fence.
//
// Every read asks for a fresh answer (cache: no-store) and nothing is kept in
// localStorage or sessionStorage, so each visit shows the latest form.
import { useEffect, useState } from 'react';
import { apiUrl } from './apiBase';
import { pacedFetch } from './edgeReadPace.js';
import { exploreMainnet, explorePageKey } from './explorePageKey.js';

// A bare row can refer to an explicitly proven nonzero output. Remember
// that alias only for this response. Explicit :0 must still mean zero.
const legacyAliases = new WeakMap();

export function exploreEventIds(body) {
  if (!body || body.success === false || !Array.isArray(body.events) ||
      (body.network !== undefined && body.network !== 'mainnet')) return null;
  const ids = new Set();
  const aliases = new Map();
  for (const row of body.events) {
    if (!exploreMainnet(row?.network)) continue;
    const point = explorePageKey(row?.tx_id, row?.outpoint_index);
    if (!point) continue;
    ids.add(point.key);
    if (!point.explicit) {
      // Conflicting records still identify their individual outputs,
      // but cannot establish which one an unqualified reference means.
      const prior = aliases.get(point.hash);
      aliases.set(point.hash, prior === undefined || prior === point.key ? point.key : null);
    }
  }
  legacyAliases.set(ids, aliases);
  return ids;
}

export function listedPageId(ids, txId) {
  const point = ids && explorePageKey(txId);
  if (!point) return null;
  const aliases = legacyAliases.get(ids);
  const key = !point.explicit && aliases?.has(point.hash) ? aliases.get(point.hash) : point.key;
  return key && ids.has(key) ? key : null;
}

export function exploreEventListed(ids, txId) {
  return listedPageId(ids, txId) !== null;
}

async function readExploreEventIds(signal) {
  const res = await pacedFetch(apiUrl('/explore/events'), {
    signal, cache: 'no-store', headers: { accept: 'application/json' },
  }, { priority: 0, timeoutMs: 8000 });
  return res.ok ? exploreEventIds(await res.json()) : null;
}

export function useExploreEvents() {
  const [state, setState] = useState({ loading: true, ids: null, error: '' });
  useEffect(() => {
    const ctrl = new AbortController();
    let revision = 0;
    const load = () => {
      const current = ++revision;
      readExploreEventIds(ctrl.signal).catch(() => null).then(ids => {
        if (ctrl.signal.aborted || current !== revision) return;
        setState(s => ({ loading: false, ids: ids || s.ids, error: ids ? '' : 'explore list did not answer' }));
      });
    };
    load();
    const t = setInterval(load, 30000);
    return () => { ctrl.abort(); clearInterval(t); };
  }, []);
  return state;
}
