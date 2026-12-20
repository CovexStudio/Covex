import { useMemo } from 'react';
import { getCurrentNetwork } from './WalletContext';
import { useWalletReview } from './useWalletReview.js';
import { normalizeNetworkId } from '../lib/kaspaNetworkIds.js';
import { fetchNowDaa, isNowDaaUsable } from '../lib/composer/nowDaa.js';

// Keep an absolute expiry bound to the lock the user saw. The wallet can
// suspend the page. A tip from before the handoff cannot validate the return.
export function checkFutureLock(reading, network, deadline) {
  if (deadline == null) return;
  if (!isNowDaaUsable(reading) || reading.network !== normalizeNetworkId(network)) {
    throw new Error('A fresh chain tip is needed to review this time lock. Check the network and try again.');
  }
  if (!Number.isSafeInteger(deadline) || deadline <= reading.nowDaa) {
    throw new Error('The chain has already reached this lock. Review a later unlock score before funding.');
  }
}

export function useLockReview(wallet, net, form) {
  const { address, activeWalletId, network, networkMismatch, appNetwork, canSignCovenant, isDevMode } = wallet;
  // Object identity, rather than a serialised stake or secret, distinguishes A → B → A.
  const scope = useMemo(() => ({
    net, address, activeWalletId, network, networkMismatch, appNetwork, canSignCovenant, isDevMode, form,
  }), [net, address, activeWalletId, network, networkMismatch, appNetwork, canSignCovenant, isDevMode, form]);
  const review = useWalletReview(scope, address);

  function checkNetwork() {
    if (getCurrentNetwork() !== net || networkMismatch ||
        (appNetwork && normalizeNetworkId(appNetwork) !== normalizeNetworkId(net))) {
      throw new Error('The wallet and selected network must match. Review the current account and try again.');
    }
  }

  function begin({ tip, deadline } = {}) {
    checkNetwork();
    checkFutureLock(tip, net, deadline);
    const request = review.begin(address);
    let reading = tip;
    const requireCurrent = () => {
      request.requireCurrent();
      checkNetwork();
      checkFutureLock(reading, net, deadline);
    };
    return {
      ...request,
      requireCurrent,
      async checkReturn() {
        request.requireCurrent();
        checkNetwork();
        if (deadline != null) {
          reading = await fetchNowDaa(net, { requireIdentity: true, signal: request.signal });
        }
        requireCurrent();
      },
    };
  }
  return { scope, begin, cancel: review.cancel };
}
