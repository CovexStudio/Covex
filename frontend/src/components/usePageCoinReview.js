import { useState, useCallback } from 'react';

export function usePageCoinReview() {
  const [dialog, setDialog] = useState(null);
  const ask = useCallback((details, signal) => new Promise((resolve, reject) => {
    signal.throwIfAborted();
    let closed = false;
    const deadline = Date.now() + 90000;
    const timer = setTimeout(() => answer(null), 90000);
    const cancel = () => answer(null);
    function answer(value) {
      if (closed) return;
      closed = true;
      signal.removeEventListener('abort', cancel);
      clearTimeout(timer);
      setDialog(null);
      try {
        signal.throwIfAborted();
        if (Date.now() >= deadline) throw new Error('Review expired. Check the current coin and try again.');
        if (!value) throw new Error('Review cancelled. Nothing was signed.');
        // Run inside the final user gesture. Never open the wallet for a
        // read-only coin lookup, or before an explicit outpoint choice.
        details.openWallet?.();
        resolve(value);
      } catch (error) { reject(error); }
    }
    signal.addEventListener('abort', cancel, { once: true });
    setDialog({ ...details, answer });
  }), []);
  return [dialog, ask];
}
