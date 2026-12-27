import { useLayoutEffect, useRef } from 'react';
import { getCurrentNetwork } from './WalletContext';
import useNowDaa from './composer/useNowDaa.js';
import { isNowDaaUsable } from '../lib/composer/nowDaa.js';
import { normalizeNetworkId } from '../lib/kaspaNetworkIds.js';

// Keep the score that priced the action. A newer observation can invalidate
// the review, but cannot silently substitute a different time in its plan.
export function reviewedHallScore(reviewed, latest, network, now = Date.now()) {
  if (normalizeNetworkId(network) !== 'mainnet' || reviewed?.network !== 'mainnet' ||
      latest?.network !== 'mainnet' || !isNowDaaUsable(reviewed, now) || !isNowDaaUsable(latest, now) ||
      latest.nowDaa < reviewed.nowDaa) {
    throw new Error('The chain reading changed or expired. Check the table again before approving.');
  }
  return reviewed.nowDaa;
}

export default function useHallClock(interval) {
  const reading = useNowDaa(true, 'mainnet', interval);
  const latest = useRef(null);
  useLayoutEffect(() => {
    latest.current = reading;
    return () => { latest.current = null; };
  }, [reading]);
  const daa = reading?.network === 'mainnet' && isNowDaaUsable(reading) ? reading.nowDaa : null;
  return {
    daa,
    clockNotice: daa === null ? reading?.reason || 'Checking the chain…' : '',
    requireDaa: () => reviewedHallScore(reading, latest.current, getCurrentNetwork()),
  };
}
