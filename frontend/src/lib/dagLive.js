// dagLive.js
// One remembered bit for the moving DAG backdrop.
// covex.dag.paused is "1" when the visitor paused the animation and "0" when it plays.
// Nothing stored means playing. prefers-reduced-motion: reduce forces a pause on top of
// that bit and does not overwrite it. When the setting lifts, the stored bit is read again.
// The legacy key covex_dag_live is copied once into the new key and then deleted.
// A locked store keeps the choice on this page only. Reading never throws.
// This module does not touch the wallet, the indexer, chain status, or the network.

import { useSyncExternalStore } from 'react';

export const DAG_PAUSE_KEY = 'covex.dag.paused';
const LEGACY_LIVE_KEY = 'covex_dag_live';

const listeners = new Set();
// Set only when storage refuses the write. null means storage is the source of truth.
let pageChoice = null;

function storage() {
  try {
    if (typeof localStorage === 'undefined') return null;
    return localStorage;
  } catch {
    return null;
  }
}

function notify() {
  for (const fn of Array.from(listeners)) fn();
}

/** Copy the old on/off key once, then delete it so it cannot stay a second switch. */
function migrateLegacy() {
  const store = storage();
  if (!store) return;
  let legacy = null;
  try {
    legacy = store.getItem(LEGACY_LIVE_KEY);
  } catch {
    return;
  }
  if (legacy === null) return;
  try {
    if (store.getItem(DAG_PAUSE_KEY) === null) {
      // The old value "0" held the backdrop still. Any other stored value meant it moved.
      store.setItem(DAG_PAUSE_KEY, legacy === '0' ? '1' : '0');
    }
    store.removeItem(LEGACY_LIVE_KEY);
  } catch {
    // The page-local choice below covers a store that accepts neither write.
  }
}

export function motionForcesDagPause() {
  try {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches === true;
  } catch {
    return false;
  }
}

/** The stored wish, ignoring reduced motion. */
export function readStoredDagPaused() {
  migrateLegacy();
  if (pageChoice !== null) return pageChoice;
  const store = storage();
  if (!store) return false;
  try {
    return store.getItem(DAG_PAUSE_KEY) === '1';
  } catch {
    return false;
  }
}

/** Effective pause: reduced motion wins, then the stored bit. Default is playing. */
export function isDagPaused() {
  const stored = readStoredDagPaused();
  if (motionForcesDagPause()) return true;
  return stored;
}

export function setDagPaused(paused) {
  const next = Boolean(paused);
  const store = storage();
  if (!store) {
    pageChoice = next;
  } else {
    try {
      store.setItem(DAG_PAUSE_KEY, next ? '1' : '0');
      store.removeItem(LEGACY_LIVE_KEY);
      pageChoice = null;
    } catch {
      pageChoice = next;
    }
  }
  notify();
}

/**
 * Flip the stored bit. Reduced motion stays paused and remembers "playing"
 * so motion can return when that setting lifts. Returns the one-shot
 * announcement, or '' when the backdrop's motion did not change.
 */
export function toggleDagPaused() {
  if (motionForcesDagPause()) {
    setDagPaused(false);
    return '';
  }
  const next = !readStoredDagPaused();
  setDagPaused(next);
  if (isDagPaused() !== next) return '';
  return next ? 'DAG paused' : 'DAG resumed';
}

export function subscribeDagPaused(fn) {
  listeners.add(fn);
  const onStorage = (e) => {
    if (!e || e.key === null || e.key === DAG_PAUSE_KEY || e.key === LEGACY_LIVE_KEY) fn();
  };
  let mql = null;
  const onMotion = () => fn();
  if (typeof window !== 'undefined') {
    window.addEventListener('storage', onStorage);
    if (typeof window.matchMedia === 'function') {
      try {
        mql = window.matchMedia('(prefers-reduced-motion: reduce)');
        if (mql && typeof mql.addEventListener === 'function') mql.addEventListener('change', onMotion);
        else if (mql && typeof mql.addListener === 'function') mql.addListener(onMotion);
      } catch {
        mql = null;
      }
    }
  }
  return () => {
    listeners.delete(fn);
    if (typeof window !== 'undefined') {
      window.removeEventListener('storage', onStorage);
      if (mql && typeof mql.removeEventListener === 'function') mql.removeEventListener('change', onMotion);
      else if (mql && typeof mql.removeListener === 'function') mql.removeListener(onMotion);
    }
  };
}

export function useDagPaused() {
  return useSyncExternalStore(subscribeDagPaused, isDagPaused, isDagPaused);
}
