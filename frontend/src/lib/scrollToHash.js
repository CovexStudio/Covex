// scrollToHash.js - the one place that turns a URL fragment into a scroll.
//
// WHY THIS FILE EXISTS. Covex is a single-page app with LAZY routes, and it had
// no hash handling at all: a repo-wide search for location.hash, useLocation().hash,
// ScrollRestoration and hashchange found nothing outside one same-page anchor. So
// every cross-route fragment link was silently dead. Measured on the working tree:
// the explorer's "Indexed" chip navigates to /about#indexed, the target section sits
// 4,738px down a 6,407px page, and scrollY stayed exactly where it was. The reader
// was thrown out of the explorer and delivered to the About hero, above nothing they
// asked for. The same link is offered from the covenant page.
//
// Two separate reasons it failed, which is why this is a retry and not a one-shot:
//   1. On a client-side navigation the browser never resolves the fragment at all,
//      because the URL changed through history.pushState.
//   2. On a hard load it resolves the fragment IMMEDIATELY, while the lazily
//      imported route is still a Suspense fallback, so the element does not exist
//      yet and nothing re-runs the attempt when it appears.
//
// Every function here is pure with respect to its injected document and scheduler,
// so the retry behaviour is unit tested rather than asserted about.

/** The element id a fragment names, decoded, or '' when it names nothing. */
export function hashTargetId(hash) {
  const raw = String(hash ?? '').trim();
  const body = raw.startsWith('#') ? raw.slice(1) : raw;
  if (!body) return '';
  try {
    return decodeURIComponent(body);
  } catch {
    // A malformed escape is still a legal element id; use it verbatim.
    return body;
  }
}

/**
 * Scroll a fragment's target into view ONCE.
 * @returns true when a target was found and scrolled, false otherwise.
 */
export function scrollToHash(hash, doc) {
  const d = doc || (typeof document === 'undefined' ? null : document);
  const id = hashTargetId(hash);
  if (!id || !d) return false;
  const el = d.getElementById(id);
  if (!el || typeof el.scrollIntoView !== 'function') return false;
  // No smooth behaviour: this fires on arrival, and the target already carries
  // scroll-mt-24 for the fixed header offset.
  el.scrollIntoView({ block: 'start' });
  return true;
}

const defaultSchedule = (fn) =>
  (typeof requestAnimationFrame === 'function' ? requestAnimationFrame(fn) : setTimeout(fn, 16));

/**
 * Try to reach a fragment target, and keep trying for a short budget so a lazy
 * route that mounts a few frames later still gets scrolled.
 *
 * @returns a cancel function, so a caller that navigates away mid-budget stops.
 */
export function followHash(hash, { doc, schedule, attempts = 60 } = {}) {
  if (!hashTargetId(hash)) return () => {};
  const run = schedule || defaultSchedule;
  let cancelled = false;
  let left = Math.max(1, attempts);
  const tick = () => {
    if (cancelled) return;
    if (scrollToHash(hash, doc)) return;
    left -= 1;
    if (left > 0) run(tick);
  };
  tick();
  return () => { cancelled = true; };
}
