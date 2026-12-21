// A document can leave before React unmounts. Cancel this subscriber only,
// including any queued batches. A restored document needs a fresh signal.
export function listingReads(start, host = window) {
  let controller = new AbortController();
  const stop = () => controller.abort();
  const resume = event => {
    if (!event.persisted || !controller.signal.aborted) return;
    controller = new AbortController();
    start(controller.signal);
  };
  host.addEventListener('beforeunload', stop);
  host.addEventListener('pagehide', stop);
  host.addEventListener('pageshow', resume);
  start(controller.signal);
  return () => {
    host.removeEventListener('beforeunload', stop);
    host.removeEventListener('pagehide', stop);
    host.removeEventListener('pageshow', resume);
    stop();
  };
}
