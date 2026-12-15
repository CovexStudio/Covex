// scrollToTop.js - land a navigation at the top of the page it goes to.
//
// WHY THIS FILE EXISTS. This app resets the scroll position on exactly nothing.
// scrollToHash.js handles a URL fragment and says so in its own header; the
// ordinary case has no handler at all, and react-router does not supply one. So a
// client-side navigation keeps whatever offset the reader already had, and a link
// at the BOTTOM of a page hands them the next route already scrolled a page-height
// down, below its heading and its first step.
//
// The footer recovery card is precisely that link. It sits in the closing band of
// every page, so "Recover a covenant now" opened /recover somewhere in its middle.
// Worse, the card renders ON /recover too, where the click is a same-route
// navigation that moves nothing whatsoever: the reader pressed the recovery button
// on the worst day of their week and remained in the footer.
//
// Pure with respect to an injected window, so the behaviour is unit tested rather
// than asserted about, matching scrollToHash.js beside it.

/**
 * Jump to the top of the document.
 * @returns true when a scroll was issued, false when there is nothing to scroll.
 */
export function scrollToTop(win) {
  const w = win || (typeof window === 'undefined' ? null : window);
  if (!w || typeof w.scrollTo !== 'function') return false;
  // Instant, not smooth. This fires as the route is changing, so an animated tween
  // would be gliding down a page the reader is already leaving. The two argument
  // form is used because it is the one every browser and the test stub implement.
  w.scrollTo(0, 0);
  return true;
}

let keepUntil = 0;
/** The next navigation, if it happens within 1.5 seconds, keeps the scroll offset. Used when an event site changes only its route values. */
export function keepScrollOnNextNavigation(now = Date.now) { keepUntil = now() + 1500; }

/**
 * Should THIS navigation reset the scroll offset?
 *
 * Split out of the shell so the policy is a truth table a test can drive, rather
 * than three conditions a regex has to recognise in JSX. Same discipline as
 * scrollToHash.js beside it: the decision is pure, the DOM call is not.
 *
 * @param navigationType react-router's 'PUSH' | 'REPLACE' | 'POP'
 * @param hash the location fragment, '' when there is none
 */
export function shouldResetScroll({ navigationType, hash } = {}) {
  // An event site changing one of its own route values (a tab, a filter) is not a page change.
  if (keepUntil) { const keep = Date.now() < keepUntil; keepUntil = 0; if (keep) return false; }
  // Back/forward: the browser's own history.scrollRestoration ('auto') puts the
  // reader back where they were, which is the entire point of pressing Back.
  if (navigationType === 'POP') return false;
  // A fragment navigation belongs to followHash, which retries across the lazy
  // route's mount. Resetting underneath it would race that retry.
  if (hash) return false;
  return true;
}

/**
 * Jump to the top now and again once the new route has painted. A lazy route can mount a moment
 * after the navigation, and a browser can restore an old offset after the first paint, so the
 * reset runs again on the next frames. Returns a cancel function.
 */
export function scrollToTopSettled(win) {
  const w = win || (typeof window === 'undefined' ? null : window);
  if (!w || typeof w.scrollTo !== 'function') return () => {};
  const timers = [];
  let rafs = [];
  scrollToTop(w);
  if (typeof w.requestAnimationFrame === 'function') {
    rafs.push(w.requestAnimationFrame(() => {
      scrollToTop(w);
      rafs.push(w.requestAnimationFrame(() => scrollToTop(w)));
    }));
  }
  [60, 250].forEach((ms) => timers.push(w.setTimeout(() => scrollToTop(w), ms)));
  return () => {
    timers.forEach((t) => w.clearTimeout(t));
    if (typeof w.cancelAnimationFrame === 'function') rafs.forEach((r) => w.cancelAnimationFrame(r));
  };
}
