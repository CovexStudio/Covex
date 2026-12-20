import { useLayoutEffect, useMemo, useRef } from 'react';

/** One explicit intent for the current page. A late reply cannot authorize a
 * different account, network, event or ticket. Abort also reaches WalletContext. */
export function useWalletReview(scope, address) {
  const request = useRef(null);
  const identity = useRef({ mounted: false, address });
  const control = useMemo(() => {
    const cancel = () => {
      request.current?.abort(new Error('Review cancelled. Check your account and the current event before trying again.'));
    };
    return {
      cancel,
      begin(expected = identity.current.address) {
        if (!identity.current.mounted) throw new Error('Review the current page again.');
        if (request.current) throw new Error('A review is already in progress. Finish or cancel it first.');
        if (expected && identity.current.address && expected !== identity.current.address) {
          throw new Error('Wallet account changed. Review the current event again.');
        }
        const controller = new AbortController();
        request.current = controller;
        identity.current.expected = expected;
        const signal = controller.signal;
        return {
          signal,
          requireCurrent() {
            signal.throwIfAborted();
            if (request.current !== controller || !identity.current.mounted) throw new Error('This review is no longer active.');
          },
          finish() {
            if (request.current === controller) request.current = null;
          },
        };
      },
    };
  }, []);
  useLayoutEffect(() => {
    const state = identity.current;
    state.mounted = true;
    return () => {
      state.mounted = false;
      control.cancel();
    };
  }, [scope, control]);
  useLayoutEffect(() => {
    const state = identity.current;
    if (request.current && state.address !== address) {
      if (state.address || (state.expected && address !== state.expected)) control.cancel();
      else state.expected = address;
    }
    state.address = address;
  }, [address, control]);
  return control;
}
