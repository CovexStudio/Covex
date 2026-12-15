// A creator button posts a typed intent. On the same page the listener has to run
// inside the click, because a queued parent message loses the browser activation
// the hosted wallet needs in order to open.

export const COVENANT_ACTION_EVENT = 'covex-covenant-action';

export function publishCovenantAction(message) {
  let handled = false;
  try {
    const target = window;
    if (target && typeof target.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
      const ev = new CustomEvent(COVENANT_ACTION_EVENT, { detail: message, cancelable: true });
      target.dispatchEvent(ev);
      handled = ev.defaultPrevented;
    }
  } catch { /* a test stub or a detached frame has no event target */ }
  if (handled) return;
  try {
    window.parent.postMessage(message, '*');
  } catch { /* no-op */ }
}
