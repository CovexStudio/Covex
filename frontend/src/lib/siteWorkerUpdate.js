// A new script can be waiting at the same URL while the old worker still
// controls the page. A controllerchange alone would miss this interval.
export function watchWorkerReplacement(registration, host, pause) {
  function check() {
    const next = registration.waiting;
    if (host.controller && next && next !== host.controller) {
      pause();
      return;
    }
    const candidate = registration.installing;
    if (!candidate) return;
    const changed = () => {
      if (candidate.state === 'installing') return;
      candidate.removeEventListener('statechange', changed);
      if (candidate.state === 'installed' && host.controller && candidate !== host.controller) pause();
    };
    candidate.addEventListener('statechange', changed);
    changed();
  }
  registration.addEventListener('updatefound', check);
  check();
}
