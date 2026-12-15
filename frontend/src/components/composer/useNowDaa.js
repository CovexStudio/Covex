// useNowDaa.js - the live nowDaa reading for the composer page (plan I4).
//
// Bridges the pure nowDaa source (lib/composer/nowDaa.js) into React state on
// the app's EXISTING network plumbing: getCurrentNetwork() /
// onNetworkChange() from WalletContext (the localStorage-backed switcher +
// 'kaspa-network-change' event every other network-aware surface already
// uses). No private copy of the network protocol.
//
// Honesty mechanics:
//   - starts at NOW_DAA_PENDING (fail-closed) and refreshes every
//     NOW_DAA_REFRESH_MS; fetchNowDaa never rejects, so a failed poll REPLACES
//     the reading with an honest 'unavailable' instead of silently keeping the
//     old number.
//   - a network switch resets to pending immediately: a reading from the
//     previous network must never validate a tree against the new one.
//   - each load takes a ticket; a response only lands if it is still the
//     NEWEST request (ticket === seq), so a slow old fetch can never overwrite
//     a fresher reading - the "no stale verdict after refresh" guarantee at
//     the transport level. useMemo in the workbench handles the render level.

import { useEffect, useState } from 'react';
import { getCurrentNetwork, onNetworkChange } from '../WalletContext';
import { fetchNowDaa, NOW_DAA_PENDING, NOW_DAA_REFRESH_MS } from '../../lib/composer/nowDaa';

export default function useNowDaa() {
  const [reading, setReading] = useState(NOW_DAA_PENDING);

  useEffect(() => {
    let alive = true;
    let seq = 0;
    const load = async (network) => {
      const ticket = ++seq;
      const next = await fetchNowDaa(network);
      if (alive && ticket === seq) setReading(next);
    };
    load(getCurrentNetwork());
    const timer = setInterval(() => {
      load(getCurrentNetwork());
    }, NOW_DAA_REFRESH_MS);
    const offNetworkChange = onNetworkChange((network) => {
      setReading(NOW_DAA_PENDING); // fail-closed while switching networks
      load(network);
    });
    return () => {
      alive = false;
      clearInterval(timer);
      offNetworkChange();
    };
  }, []);

  return reading;
}
