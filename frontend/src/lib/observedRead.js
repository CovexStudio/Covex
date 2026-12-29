// Read-only views. Never call this for approval, signing or submission.
export function watchObservedRead(read, publish, { interval = 8000, timeout = 12000,
  page = globalThis.document, host = globalThis.window } = {}) {
  let stopped = false;
  // The host can report offline while Covex is reachable (for example
  // behind a VPN). Start with a bounded read. An actual disconnect event
  // still cancels it and suspends the poll until the next online event.
  let offline = false;
  let current = false;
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
    current = result.status === 'ok';
    publish(result);
    // Expire the last success even when a later network read never finishes.
    if (result.status === 'ok') expiry = setTimeout(() => {
      if (!stopped) publish({ status: 'unavailable' });
    }, interval + timeout);
    next = setTimeout(refresh, interval);
  };
  function refresh() {
    if (stopped || offline || attempt || page?.hidden) return;
    clearTimeout(next);
    const call = { controller: new AbortController(), started: Date.now() };
    attempt = call;
    call.deadline = setTimeout(() => {
      publishResult(call, { status: 'unavailable' });
      call.controller.abort();
    }, timeout);
    Promise.resolve().then(() => {
      call.controller.signal.throwIfAborted();
      return read(call.controller.signal);
    }).then(value => {
      // A suspended tab may receive its promise before its overdue timeout.
      const elapsed = Date.now() - call.started;
      publishResult(call, elapsed >= 0 && elapsed < timeout
        ? { status: 'ok', value } : { status: 'unavailable' });
    }, () => publishResult(call, { status: 'unavailable' }));
  }
  function suspend() {
    clear();
    current = false;
    if (!stopped) publish({ status: 'unavailable' });
  }
  // A single reconnect can generate online, visibilitychange and pageshow.
  // Re-read once after suspension, then let the regular poll own expiry.
  const resume = () => { if (!current) refresh(); };
  const disconnect = () => { offline = true; suspend(); };
  const reconnect = () => { offline = false; resume(); };
  const visibility = () => page?.hidden ? suspend() : resume();
  page?.addEventListener('visibilitychange', visibility);
  host?.addEventListener('offline', disconnect);
  host?.addEventListener('pagehide', suspend);
  host?.addEventListener('online', reconnect);
  host?.addEventListener('pageshow', resume);
  refresh();
  return () => {
    stopped = true;
    clear();
    page?.removeEventListener('visibilitychange', visibility);
    host?.removeEventListener('offline', disconnect);
    host?.removeEventListener('pagehide', suspend);
    host?.removeEventListener('online', reconnect);
    host?.removeEventListener('pageshow', resume);
  };
}
