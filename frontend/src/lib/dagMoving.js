// Whether live BlockDAG blocks have changed position. The Kaspa lockup waits
// on this. A loaded iframe, a frozen frame, and the sketch fallback are not motion.
import { useSyncExternalStore } from 'react';

let moving = false;
const listeners = new Set();

export function getDagMoving() {
  return moving;
}

export function setDagMoving(next) {
  const value = next === true;
  if (value === moving) return;
  moving = value;
  for (const fn of Array.from(listeners)) fn();
}

export function subscribeDagMoving(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function useDagMoving() {
  return useSyncExternalStore(subscribeDagMoving, getDagMoving, () => false);
}

// Two nonempty samples. A new key or a shift past half a pixel counts.
// Sub-pixel noise and an empty first read do not.
export function samplesShowMotion(prev, next) {
  if (!prev || !next || prev.length === 0 || next.length === 0) return false;
  const byKey = new Map();
  for (const block of prev) byKey.set(block.key, block);
  if (prev.length !== next.length) return true;
  for (const block of next) {
    const old = byKey.get(block.key);
    if (!old) return true;
    if (Math.abs(block.x - old.x) > 0.5 || Math.abs(block.y - old.y) > 0.5) return true;
  }
  return false;
}
