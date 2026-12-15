// Kaspa eater pose. The lockup moves alone.
import { useSyncExternalStore } from 'react';

const EMPTY = Object.freeze({ x: 0, y: 0, size: 92, visible: false });

let spot = EMPTY;
const listeners = new Set();

export function getEaterSpot() {
  return spot;
}

export function setEaterSpot(next) {
  const x = Number(next && next.x) || 0;
  const y = Number(next && next.y) || 0;
  const size = Number(next && next.size) || 92;
  const visible = Boolean(next && next.visible);
  const prev = spot;
  if (prev.x === x && prev.y === y && prev.size === size && prev.visible === visible) return;
  spot = { x, y, size, visible };
  for (const fn of Array.from(listeners)) fn();
}

export function subscribeEaterSpot(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function useEaterSpot() {
  return useSyncExternalStore(subscribeEaterSpot, getEaterSpot, getEaterSpot);
}
