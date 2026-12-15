// useLiveBalances - real-time locked balances for a set of covenant addresses.
//
// Each covenant locks funds in its on-chain address. The funded amount the backend indexes
// (amount_kaspa) is a snapshot captured at deploy time and is NEVER decremented when the covenant
// is spent, so it cannot tell you what is locked RIGHT NOW. This hook fetches the LIVE balance of
// each address from THIS site's own API (GET /address/balances on it, answered by the node the
// site runs; lib/kaspaPublicApi.js), fifty addresses per request, so a page of covenants is two
// requests to one origin instead of one request per covenant to a third party. It never falls
// back to the public indexer: this is live decoration, and a list of every address on the page
// is not something to hand to anyone else when the site's own node is unavailable. When it is
// unavailable the covenants simply show as active, which is the honest unknown.
//
// A covenant whose live balance is 0 has been spent (used up). Honesty rule: we only ever report
// 'spent' when a balance fetch SUCCEEDS and returns 0. A failed/aborted/in-flight fetch is
// 'loading' or 'error', never 'spent' - a transport hiccup must not mislabel a funded covenant.
// An address the API left out of its answer (the node gave no balance for it) is 'error' too:
// the API deliberately omits rather than writes a 0 it did not see.
//
// A short-TTL module cache keeps the request volume sane even when many covenants are on screen,
// and dedupes across components and re-renders.

import { useEffect, useState } from 'react';
import { fetchAddressBalancesSompi, hasPublicApi, sompiToKas } from './kaspaPublicApi.js';

// `${network}:${address}` -> { sompi, ts }. Shared across every consumer + render.
const CACHE = new Map();
const TTL_MS = 30000; // a cached balance is considered fresh for 30s

/**
 * @param {string[]} addresses - covenant on-chain addresses to watch.
 * @param {string} network - the active network (mainnet).
 * @param {{intervalMs?:number, max?:number}} [opts]
 * @returns {Record<string,{sompi:number|null,kas:number|null,status:'loading'|'ok'|'error'}>}
 *          keyed by address. Absent address => not yet started (treat as unknown, i.e. active).
 */
export function useLiveBalances(addresses, network, opts = {}) {
  const { intervalMs = 45000, max = 150 } = opts;
  const [byAddr, setByAddr] = useState({});

  // Stable dependency: a sorted, de-duped, capped join of the addresses. Avoids re-running the
  // effect on every render just because a new array identity arrived with the same contents.
  const unique = Array.from(new Set((addresses || []).filter(Boolean))).slice(0, max);
  const addrKey = unique.join('|');

  useEffect(() => {
    if (!addrKey || !hasPublicApi(network)) return undefined;
    const list = addrKey.split('|');
    let cancelled = false;
    const ac = new AbortController();

    const fetchAll = async (force) => {
      // Serve what the cache still vouches for; ask the API for the rest, in one batch.
      const stale = [];
      const fromCache = {};
      for (const address of list) {
        const cached = CACHE.get(`${network}:${address}`);
        if (!force && cached && Date.now() - cached.ts < TTL_MS) fromCache[address] = cached.sompi;
        else stale.push(address);
      }
      if (cancelled) return;
      if (Object.keys(fromCache).length) {
        setByAddr((m) => {
          let next = m;
          for (const [address, sompi] of Object.entries(fromCache)) {
            const cur = next[address];
            if (cur && cur.status === 'ok' && cur.sompi === sompi) continue;
            if (next === m) next = { ...m };
            next[address] = { sompi, kas: sompiToKas(sompi), status: 'ok' };
          }
          return next;
        });
      }
      if (stale.length === 0) return;
      let answered = null;
      try {
        answered = await fetchAddressBalancesSompi(stale, network, ac.signal);
      } catch {
        if (cancelled || ac.signal.aborted) return;
        answered = null;
      }
      if (cancelled) return;
      const now = Date.now();
      setByAddr((m) => {
        const next = { ...m };
        for (const address of stale) {
          const sompi = answered ? answered[address] : undefined;
          if (typeof sompi === 'number') {
            CACHE.set(`${network}:${address}`, { sompi, ts: now });
            next[address] = { sompi, kas: sompiToKas(sompi), status: 'ok' };
          } else if (!(m[address] && m[address].status === 'ok')) {
            // Never downgrade a previously-good reading to error on a transient failure, and
            // never invent a 0 for an address the API did not answer for.
            next[address] = { sompi: null, kas: null, status: 'error' };
          }
        }
        return next;
      });
    };

    fetchAll(false);
    const id = setInterval(() => fetchAll(true), intervalMs);
    return () => { cancelled = true; ac.abort(); clearInterval(id); };
  }, [addrKey, network, intervalMs]);

  return byAddr;
}

// A covenant is spent (used up) only when a live balance fetch SUCCEEDED and returned exactly 0.
// Unknown / loading / error => not spent (shown as active), so a node hiccup never hides a covenant.
export function isSpentByLiveBalance(liveBalance) {
  return !!liveBalance && liveBalance.status === 'ok' && liveBalance.sompi === 0;
}
