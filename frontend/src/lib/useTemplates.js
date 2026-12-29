import { useState, useEffect, useRef } from 'react';
import { COIN_SENT_EVENT } from './coinActions.js';
import { apiUrl } from './apiBase';
import { isNodeBusy, nodeCatchingUpMessage, pacedFetch } from './edgeReadPace.js';
import { observeDaa } from './daa.js';
import { gameClockFrame, gameClockSample } from './gameClock.js';

// NG worker kinds (Connect 4, checkers, dead man's switch) play through their own panel.
export const NG_KINDS = new Set(['connect4', 'checkers', 'dead_switch']);
/* * Kinds with a full site at /c/:kind ; chess keeps its own pages. */
export const COVENANT_SITE_KINDS = new Set(['price_event', 'pool_event', 'guess_cent', 'tic_match', 'connect4', 'checkers', 'dead_switch']);

export function useTemplates() {
  const [state, setState] = useState({ loading: true, body: null, error: '', clock: null });
  const refresh = useRef(null);
  useEffect(() => {
    let lastClock, generation = 0, disconnected = false;
    const load = async (signal) => {
      if (disconnected || document.hidden) return;
      const current = ++generation;
      const startedAt = Date.now();
      try {
        const res = await pacedFetch(apiUrl('/events/templates'), { signal, cache: 'no-store', headers: { accept: 'application/json' } }, { priority: 0, timeoutMs: 12000 });
        const body = await res.json().catch(() => null);
        if (signal.aborted || current !== generation) return;
        if (!res.ok || body?.success !== true || body.error) {
          setState((s) => ({
            loading: false,
            body: s.body, clock: null,
            error: isNodeBusy(res.status)
              ? nodeCatchingUpMessage(!!s.body)
              : (s.body ? 'The game index did not answer. Showing the last reading.' : 'The game index did not answer.'),
          }));
          return;
        }
        const clock = gameClockSample(body, startedAt, lastClock);
        if (clock && clock !== lastClock) {
          lastClock = clock;
          observeDaa(clock.nowDaa, startedAt);
        }
        setState({ loading: false, body, clock: gameClockFrame(clock), error: '' });
      } catch {
        if (signal.aborted || current !== generation) return;
        setState((s) => ({ loading: false, body: s.body, clock: null, error: nodeCatchingUpMessage(!!s.body) }));
      }
    };
    const ctrl = new AbortController();
    const invalidate = () => {
      generation++;
      setState(s => disconnected
        ? { ...s, loading: false, clock: null, error: 'Reconnect to check the game index.' }
        : { ...s, clock: null });
    };
    const resume = () => load(ctrl.signal);
    refresh.current = resume;
    const offline = () => { disconnected = true; invalidate(); };
    const online = () => { disconnected = false; resume(); };
    const visibility = () => document.hidden ? invalidate() : resume();
    document.addEventListener('visibilitychange', visibility);
    window.addEventListener('offline', offline);
    window.addEventListener('online', online);
    load(ctrl.signal);
    const t = setInterval(() => load(ctrl.signal), 30000);
    // A step was just sent from this browser: read the listing again soon, not in 30 seconds.
    const soon = [];
    const onSent = () => { for (const ms of [2500, 6000, 12000, 20000]) soon.push(setTimeout(() => load(ctrl.signal), ms)); };
    if (typeof window !== 'undefined') window.addEventListener(COIN_SENT_EVENT, onSent);
    return () => {
      refresh.current = null;
      document.removeEventListener('visibilitychange', visibility);
      window.removeEventListener('offline', offline);
      window.removeEventListener('online', online);
      ctrl.abort(); clearInterval(t); soon.forEach(clearTimeout);
      if (typeof window !== 'undefined') window.removeEventListener(COIN_SENT_EVENT, onSent);
    };
  }, []);
  return { ...state, refresh: () => refresh.current?.() };
}
