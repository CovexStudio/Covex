// Read-only views. Never call this for approval, signing or submission.
export function watchObservedRead(read, publish, { interval = 8000, timeout = 12000,
  page = globalThis.document, host = globalThis.window } = {}) {
  let stopped = false;
  let attempt;
  let next;
  let expiry;
  const clear = () => {
    clearTimeout(next);
    clearTimeout(expiry);
    if (attempt) {
      clearTimeout(attempt.deadline);
      attempt.controller.abort();
      attempt = null;
    }
  };
  const publishResult = (call, result) => {
    if (stopped || attempt !== call || call.controller.signal.aborted) return;
    clearTimeout(call.deadline);
    clearTimeout(expiry);
    attempt = null;
    publish(result);
    // Expire the last success even when a later network read never finishes.
    if (result.status === 'ok') expiry = setTimeout(() => {
      if (!stopped) publish({ status: 'unavailable' });
    }, interval + timeout);
    next = setTimeout(refresh, interval);
  };
  function refresh() {
    if (stopped || attempt || page?.hidden) return;
    clearTimeout(next);
    const call = { controller: new AbortController() };
    attempt = call;
    call.deadline = setTimeout(() => {
      publishResult(call, { status: 'unavailable' });
      call.controller.abort();
    }, timeout);
    Promise.resolve().then(() => {
      call.controller.signal.throwIfAborted();
      return read(call.controller.signal);
    }).then(value => publishResult(call, { status: 'ok', value }),
      () => publishResult(call, { status: 'unavailable' }));
  }
  function suspend() {
    clear();
    if (!stopped) publish({ status: 'unavailable' });
  }
  const visibility = () => page?.hidden ? suspend() : refresh();
  page?.addEventListener('visibilitychange', visibility);
  host?.addEventListener('offline', suspend);
  host?.addEventListener('pagehide', suspend);
  host?.addEventListener('online', refresh);
  host?.addEventListener('pageshow', refresh);
  refresh();
  return () => {
    stopped = true;
    clear();
    page?.removeEventListener('visibilitychange', visibility);
    host?.removeEventListener('offline', suspend);
    host?.removeEventListener('pagehide', suspend);
    host?.removeEventListener('online', refresh);
    host?.removeEventListener('pageshow', refresh);
  };
}
