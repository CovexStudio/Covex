import { useEffect, useReducer } from 'react';
import { isNowDaaUsable } from './composer/nowDaa.js';
import { tickDaa } from './daa.js';
import { safeUint } from './exactUint.js';

// The template endpoint can return the board without a node score. Never
// renew the age of a frozen score, including across a failed refresh.
export function gameClockSample(body, startedAt, previous) {
  const score = safeUint(body?.virtual_daa_score);
  if (!score || body.success !== true || body.error || !Number.isSafeInteger(startedAt) || startedAt < 0) return null;
  if (previous?.nowDaa === score) return previous;
  return { state: 'live', nowDaa: score, fetchedAtMs: startedAt };
}

export function gameClockEstimate(reading, now = Date.now()) {
  if (!isNowDaaUsable(reading, now)) return null;
  return safeUint(tickDaa(reading.nowDaa, reading.fetchedAtMs, now));
}

// Read the wall clock on every render instead of adding a second on each
// timer callback. A suspended tab may skip many callbacks before resuming.
export function useGameClock(reading, interval = 1000) {
  const [, tick] = useReducer(value => value + 1, 0);
  useEffect(() => {
    if (!reading) return;
    const timer = setInterval(tick, interval);
    return () => clearInterval(timer);
  }, [reading, interval]);
  return gameClockEstimate(reading);
}
