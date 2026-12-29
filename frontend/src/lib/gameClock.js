import { useEffect, useState } from 'react';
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

// Arrival starts a display frame. The request start still limits freshness.
// Keep even an unchanged score's arrival separate from its original sample.
export function gameClockFrame(reading, receivedAtMs = Date.now()) {
  return reading ? { ...reading, receivedAtMs } : null;
}

// Use a single wall time for all clocks, UTC estimates and price ages.
// A new response can arrive between ticks. Render that frame at receipt,
// then keep sampling the wall clock so suspended tabs skip elapsed ticks.
export function useGameClock(reading, interval = 1000) {
  const [tick, setTick] = useState(() => ({ reading, nowMs: Date.now() }));
  useEffect(() => {
    const sample = () => setTick({ reading, nowMs: Date.now() });
    const timer = window.setInterval(sample, reading ? interval : 1000);
    document.addEventListener('visibilitychange', sample);
    window.addEventListener('pageshow', sample);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', sample);
      window.removeEventListener('pageshow', sample);
    };
  }, [reading, interval]);
  const nowMs = reading && tick.reading !== reading ? reading.receivedAtMs : tick.nowMs;
  return { nowMs, daa: gameClockEstimate(reading, nowMs) };
}
