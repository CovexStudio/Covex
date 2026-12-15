// flag.js - fail-closed kill switch for the visual AND/OR covenant composer.
//
// Fail-closed build-flag pattern: a build-time Vite env flag that is OFF unless
// EXPLICITLY enabled. (It used to cite a flag in lib/gamePot.js as its precedent;
// that module went with the proof-settled kinds, so the pattern is stated here.) Absent,
// empty, falsy-looking, or garbage values all read as disabled, so a
// misconfigured build can never accidentally expose the composer. App.jsx
// keeps /composer registered either way. When this returns false the route
// shows a one-line explanation and does not load the composer page.
// pages/Composer.jsx re-checks the flag (defense in depth for a stray direct mount).
//
// This module must stay dependency-free: it is statically imported by App.jsx
// (the eager entry graph), while the composer engine and page load lazily.
// composerRoute.lazyShell.test.js pins both properties; composer.flag.test.js
// pins the fail-closed semantics.

/**
 * Is the covenant composer enabled in THIS build? Default off. Flip with the
 * Vite env `VITE_COVEX_COMPOSER=1` (build-time). Fail-closed: anything but an
 * explicit '1' / 'true' disables it.
 */
export function composerEnabled() {
  try {
    const v = import.meta?.env?.VITE_COVEX_COMPOSER;
    return v === '1' || v === 'true' || v === true;
  } catch {
    return false;
  }
}
