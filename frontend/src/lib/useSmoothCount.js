// Smooth a number toward its target on a monotonic clock.
//
// Covex number doctrine (this hook is the enforcement point for the hero
// snapshot card): a displayed figure may take the scenic route, but it must
// always ARRIVE at the exact value the backend sent, and it must never move
// because of anything the user filtered, paged or toggled (the data layer
// guarantees that part; see lib/explorerResponse.js readSnapshotStats).
//
// Contract:
//  - animates on FIRST PAINT (0 -> target, FIRST_MS) and on a GENUINE target
//    change (value currently on screen -> target, CHANGE_MS). An unchanged
//    target does nothing at all: no rAF, no state write, so a poll that changes
//    nothing costs zero frames.
//  - interrupts re-target from the value CURRENTLY ON SCREEN, never from zero.
//  - always lands on the exact target (tweenTo returns `to` by identity at
//    p >= 1; see lib/countUp.js).
//  - prefers-reduced-motion snaps. No window / no requestAnimationFrame snaps
//    (SSR-safe: renderToStaticMarkup shows the truth immediately).
//  - a setTimeout(duration + 500) guard forces the truth if rAF is throttled
//    (background tab), mirroring the guard the old Explorer hook had.
//
// Deliberately JSX-free: the hook returns a number and the caller owns the
// <span>, so this file stays out of the eager-smoke COVERAGE table's .jsx sweep.

import { useEffect, useRef, useState } from 'react';
import usePrefersReducedMotion from './usePrefersReducedMotion';
import { easeOutCubic, tweenTo } from './countUp';

export const FIRST_MS = 1100;
export const CHANGE_MS = 550;

const toNum = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

const canAnimate = () =>
  typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function';

export function useSmoothCount(target, opts = {}) {
  const { firstMs = FIRST_MS, changeMs = CHANGE_MS } = opts;
  const reduced = usePrefersReducedMotion();
  const t = toNum(target);
  // With no rAF available (server render / node test env) initialise to the
  // truth, so a static render shows the real value, never a zero.
  const [shown, setShown] = useState(() => (canAnimate() ? 0 : t));
  const shownRef = useRef(canAnimate() ? 0 : t); // mirror for interrupt-time reads
  const lastTarget = useRef(null); // last target handled; null until the first effect run
  const firstDone = useRef(false); // the first NON-ZERO target gets the long first-paint sweep

  useEffect(() => {
    const land = (v) => {
      shownRef.current = v;
      setShown(v);
    };
    if (lastTarget.current === t) {
      // Same target, effect re-ran anyway (e.g. a reduced-motion flip cancelled
      // a sweep mid-flight): make sure the truth is on screen.
      if (shownRef.current !== t) land(t);
      return undefined;
    }
    lastTarget.current = t;
    if (!canAnimate() || reduced) {
      land(t);
      return undefined;
    }
    if (t === 0 && !firstDone.current) {
      // A zero before the data arrives is not the first-paint moment; snap and
      // keep the long sweep for the first real value.
      land(0);
      return undefined;
    }
    const isFirst = !firstDone.current;
    firstDone.current = true;
    const duration = isFirst ? firstMs : changeMs;
    const from = shownRef.current;
    let raf = 0;
    let start = 0;
    let done = false;
    const finish = () => {
      if (!done) {
        done = true;
        land(t);
      }
    };
    const tick = (ts) => {
      if (done) return;
      if (!start) start = ts;
      const p = (ts - start) / duration;
      if (p >= 1) {
        finish();
        return;
      }
      const v = tweenTo(from, t, easeOutCubic(p));
      shownRef.current = v;
      setShown(v);
      raf = window.requestAnimationFrame(tick);
    };
    raf = window.requestAnimationFrame(tick);
    // rAF does not fire in a hidden tab; force the truth shortly after the
    // sweep would have ended.
    const guard = setTimeout(finish, duration + 500);
    return () => {
      done = true;
      window.cancelAnimationFrame(raf);
      clearTimeout(guard);
    };
  }, [t, reduced, firstMs, changeMs]);

  return shown;
}
