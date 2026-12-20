export function boundedApproval(task, ms, message, signal) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const deadline = Date.now() + ms;
    const host = typeof window === 'undefined' ? null : window;
    const expire = () => {
      const err = new Error(message);
      err.name = 'TimeoutError';
      finish(reject, err);
    };
    const resume = () => { if (Date.now() >= deadline) expire(); };
    function finish(fn, value) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      host?.removeEventListener?.('focus', resume);
      host?.removeEventListener?.('pageshow', resume);
      host?.document?.removeEventListener?.('visibilitychange', resume);
      signal?.removeEventListener?.('abort', abort);
      fn(value);
    }
    const abort = () => finish(reject, signal.reason || new Error('Signature cancelled.'));
    const timer = setTimeout(expire, ms);
    host?.addEventListener?.('focus', resume);
    host?.addEventListener?.('pageshow', resume);
    host?.document?.addEventListener?.('visibilitychange', resume);
    if (signal?.aborted) return abort();
    signal?.addEventListener?.('abort', abort, { once: true });
    try { Promise.resolve(task()).then(v => Date.now() >= deadline ? expire() : finish(resolve, v), e => finish(reject, e)); }
    catch (e) { finish(reject, e); }
  });
}

/** Race body parsing and the transport against the same deadline. Cancel
 * even if an injected implementation ignores the signal and answers later. */
export async function inRequestWindow(task, timeoutMs, message, signal) {
  const request = new AbortController();
  const cancel = () => request.abort(signal.reason);
  if (signal?.aborted) cancel();
  else signal?.addEventListener('abort', cancel, { once: true });
  try {
    return await boundedApproval(() => task(request.signal), timeoutMs, message, request.signal);
  } finally {
    request.abort();
    signal?.removeEventListener('abort', cancel);
  }
}
