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
 * True for an old link to the home page's results band (/#explorer-results).
 * Explore is its own page at /explore, so RouteMeta sends these there, at the top.
 */
export function isLegacyExploreLink(pathname, hash) {
  const p = String(pathname ?? '');
  return (p === '/' || p === '') && hashTargetId(hash) === 'explorer-results';
}

// A programmatic jump can be painted before WebKit delivers its scroll event.
// Use the actual post-jump offset so a fragment near the top keeps the DAG visible.
export function syncHeaderScroll(doc) {
  const root = doc?.documentElement;
  if (!root?.dataset) return;
  const y = doc.defaultView?.scrollY ?? root.scrollTop ?? doc.body?.scrollTop ?? 0;
  if (y > 4) {
    if (root.dataset.headerScrolled !== '1') root.dataset.headerScrolled = '1';
  } else if (root.dataset.headerScrolled) {
    delete root.dataset.headerScrolled;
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
  if (el.hasAttribute?.('data-focus-fragment')) el.focus?.({ preventScroll: true });
  el.scrollIntoView({ block: 'start' });
  syncHeaderScroll(d);
  return true;
}

const defaultSchedule = (fn) =>
  (typeof requestAnimationFrame === 'function' ? requestAnimationFrame(fn) : setTimeout(fn, 16));

/**
 * Try to reach a fragment target, and keep trying for a short budget so a lazy
 * route that mounts a few frames later still gets scrolled.
 *
 * SETTLE (explore-fix-1216). Reaching the target once is not enough when the
 * content ABOVE it is still growing: /explore lands on /#explorer-results, the
 * scroll ran about 0.4 to 0.6 s after load, then the hero, covers and fonts above
 * the results band finished laying out and pushed the band about 400px down. The
 * reader was left mid hero (scrollY 495 with the band at 901 on a 1440 wide
 * screen, 520 vs 900 at 390), at neither the top of the page nor the section the
 * link named. So after the first hit, for settleFrames frames, the target is put
 * back at its scroll margin whenever it drifts by more than 2px. Any wheel, touch,
 * key or pointer input from the reader ends this at once, so it never fights a
 * reader who has started to scroll. A target without getBoundingClientRect (the
 * unit test fakes) skips the settle phase.
 *
 * @returns a cancel function, so a caller that navigates away mid-budget stops.
 */
export function followHash(hash, { doc, schedule, attempts = 60, settleFrames = 150, win } = {}) {
  if (!hashTargetId(hash)) return () => {};
  const run = schedule || defaultSchedule;
  const w = win || (typeof window === 'undefined' ? null : window);
  const USER_INPUT = ['wheel', 'touchstart', 'keydown', 'pointerdown'];
  let cancelled = false;
  let listening = false;
  let left = Math.max(1, attempts);
  let settleLeft = Math.max(0, settleFrames);
  const stopForReader = () => { cancelled = true; detach(); };
  function attach() {
    if (!w || listening || typeof w.addEventListener !== 'function') return;
    listening = true;
    for (const t of USER_INPUT) w.addEventListener(t, stopForReader, { passive: true, capture: true });
  }
  function detach() {
    if (!w || !listening || typeof w.removeEventListener !== 'function') return;
    listening = false;
    for (const t of USER_INPUT) w.removeEventListener(t, stopForReader, { capture: true });
  }
  const target = () => {
    const d = doc || (typeof document === 'undefined' ? null : document);
    return d ? d.getElementById(hashTargetId(hash)) : null;
  };
  // Where scrollIntoView({ block: 'start' }) puts the target: its own scroll margin
  // plus the page's scroll padding (the fixed header offset).
  const marginOf = (el) => {
    const view = (el.ownerDocument && el.ownerDocument.defaultView) || w;
    if (!view || typeof view.getComputedStyle !== 'function') return 0;
    const root = el.ownerDocument && el.ownerDocument.documentElement;
    const pad = root ? parseFloat(view.getComputedStyle(root).scrollPaddingTop) || 0 : 0;
    return (parseFloat(view.getComputedStyle(el).scrollMarginTop) || 0) + pad;
  };
  // At the bottom of a short page the target cannot reach its margin; nothing to fix.
  const atBottom = (el) => {
    const view = (el.ownerDocument && el.ownerDocument.defaultView) || w;
    const root = el.ownerDocument && el.ownerDocument.documentElement;
    if (!view || !root || typeof view.scrollY !== 'number') return false;
    return view.scrollY + (view.innerHeight || 0) >= (root.scrollHeight || 0) - 1;
  };
  const settle = () => {
    if (cancelled) return;
    const el = target();
    if (el && typeof el.getBoundingClientRect === 'function' && typeof el.scrollIntoView === 'function') {
      const drift = el.getBoundingClientRect().top - marginOf(el);
      if (Math.abs(drift) > 2 && !(drift > 0 && atBottom(el))) {
        el.scrollIntoView({ block: 'start' });
        syncHeaderScroll(el.ownerDocument || doc);
      }
    }
    settleLeft -= 1;
    if (settleLeft > 0) run(settle);
    else detach();
  };
  const tick = () => {
    if (cancelled) return;
    if (scrollToHash(hash, doc)) {
      const el = target();
      if (settleLeft > 0 && el && typeof el.getBoundingClientRect === 'function') {
        attach();
        run(settle);
      }
      return;
    }
    left -= 1;
    if (left > 0) run(tick);
  };
  tick();
  return () => { cancelled = true; detach(); };
}
