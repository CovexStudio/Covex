import { requireCurrentSite } from './siteUpdate.js';
// The extension's cancellation handle belongs to exactly one review promise.
// Capture it before any async adapter unwraps it. Never serialize the signal or
// turn a local withdrawal into an assertion that nothing was signed or sent.
export function walletReviewRequest(signal, start) {
  signal?.throwIfAborted();
  requireCurrentSite();
  const reply = start();
  if (!signal) return reply;

  return new Promise((resolve, reject) => {
    const cancel = () => {
      reject(signal.reason || new Error('Review withdrawn. Check the wallet for its final status.'));
      try {
        Promise.resolve(reply?.cancelCovexReview?.()).catch(() => {});
      } catch { /* The provider may already have lost the response channel. */ }
    };
    if (signal.aborted) cancel();
    else signal.addEventListener('abort', cancel, { once: true });
    // Observe the provider even after withdrawal so a late refusal is handled.
    Promise.resolve(reply).then(
      result => { signal.removeEventListener('abort', cancel); resolve(result); },
      error => { signal.removeEventListener('abort', cancel); reject(error); },
    );
  });
}
