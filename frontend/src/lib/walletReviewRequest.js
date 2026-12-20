// The extension's cancellation handle belongs to exactly one review promise.
// Capture it before any async adapter unwraps it. Never serialize the signal or
// turn a local withdrawal into an assertion that nothing was signed or sent.
export function walletReviewRequest(signal, start) {
  signal?.throwIfAborted();
  const reply = start();
  if (!signal || typeof reply?.cancelCovexReview !== 'function') return reply;
  const cancel = () => {
    try { reply.cancelCovexReview(); } catch { /* the outer deadline still applies */ }
  };
  if (signal.aborted) cancel();
  else signal.addEventListener('abort', cancel, { once: true });
  return Promise.resolve(reply).finally(() => signal.removeEventListener('abort', cancel));
}
