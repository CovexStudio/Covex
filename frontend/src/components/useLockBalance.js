import { useEffect, useMemo, useRef, useState } from 'react';
import { apiUrl } from '../lib/apiBase.js';
import { pacedFetch } from '../lib/edgeReadPace.js';
import { exactKasFromSompi } from '../lib/deployQuote.js';
import { readLockBalance } from '../lib/lockFields.js';

export function useLockBalance(address, net) {
  // A read belongs to one account selection even when the visitor switches
  // A → B → A. Max always requests an uncached snapshot.
  const owner = useMemo(() => ({ address, net }), [address, net]);
  const pending = useRef(null);
  const [reading, setReading] = useState(null);
  const [refreshing, setRefreshing] = useState(null);
  const refresh = useMemo(() => async (force = true) => {
    pending.current?.abort();
    if (!owner.address) return null;
    const controller = new AbortController();
    const { signal } = controller;
    pending.current = controller;
    const timer = setTimeout(() => controller.abort(), 12000);
    let amount = null;
    try {
      const url = apiUrl(`/balance/${encodeURIComponent(owner.address)}?network=${encodeURIComponent(owner.net)}`);
      const response = await pacedFetch(url, force ? { signal, cache: 'no-store' } : { signal }, { timeoutMs: 12000 });
      if (response.ok) amount = readLockBalance(await response.json(), owner.address, owner.net);
    } catch { /* Unavailable balances never overwrite a typed amount. */ }
    finally { clearTimeout(timer); }
    if (pending.current !== controller) return null;
    pending.current = null;
    if (signal.aborted) amount = null;
    setReading({ owner, amount });
    setRefreshing(null);
    return amount;
  }, [owner]);

  useEffect(() => {
    if (!owner.address) return;
    refresh(false);
    return () => {
      pending.current?.abort();
      pending.current = null;
    };
  }, [owner, refresh]);

  return {
    refresh() { setRefreshing(owner); return refresh(true); },
    balLoading: Boolean(address && (reading?.owner !== owner || refreshing === owner)),
    availKas: reading?.owner === owner && reading.amount !== null ? exactKasFromSompi(reading.amount) : null,
  };
}
