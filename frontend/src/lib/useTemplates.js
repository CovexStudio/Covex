import { useState, useEffect } from 'react';
import { COIN_SENT_EVENT } from './coinActions.js';
import { apiUrl } from './apiBase';
import { isNodeBusy, nodeCatchingUpMessage, pacedFetch } from './edgeReadPace.js';
import { observeDaa } from './daa.js';

// NG worker kinds (Connect 4, checkers, dead man's switch) play through their own panel.
export const NG_KINDS = new Set(['connect4', 'checkers', 'dead_switch']);
/* * Kinds with a full site at /c/:kind ; chess keeps its own pages. */
export const COVENANT_SITE_KINDS = new Set(['price_event', 'pool_event', 'guess_cent', 'tic_match', 'connect4', 'checkers', 'dead_switch']);

export function useTemplates() {
  const [state, setState] = useState({ loading: true, body: null, error: '' });
  useEffect(() => {
    const load = async (signal) => {
      try {
        const res = await pacedFetch(apiUrl('/events/templates'), { signal, headers: { accept: 'application/json' } }, { priority: 0, timeoutMs: 12000 });
        const body = await res.json().catch(() => null);
        if (!res.ok || !body?.success) {
          setState((s) => ({
            loading: false,
            body: s.body,
            error: isNodeBusy(res.status)
              ? nodeCatchingUpMessage(!!s.body)
              : (s.body ? 'The game index did not answer. Showing the last reading.' : 'The game index did not answer.'),
          }));
          return;
        }
        if (body?.virtual_daa_score != null) observeDaa(body.virtual_daa_score, Date.now());
        setState({ loading: false, body, error: '' });
      } catch (err) {
        if (err?.name === 'AbortError' && signal?.aborted) return;
        setState((s) => ({ loading: false, body: s.body, error: nodeCatchingUpMessage(!!s.body) }));
      }
    };
    const ctrl = new AbortController();
    load(ctrl.signal);
    const t = setInterval(() => load(ctrl.signal), 30000);
    // A step was just sent from this browser: read the listing again soon, not in 30 seconds.
    const soon = [];
    const onSent = () => { for (const ms of [2500, 6000, 12000, 20000]) soon.push(setTimeout(() => load(ctrl.signal), ms)); };
    if (typeof window !== 'undefined') window.addEventListener(COIN_SENT_EVENT, onSent);
    return () => {
      ctrl.abort(); clearInterval(t); soon.forEach(clearTimeout);
      if (typeof window !== 'undefined') window.removeEventListener(COIN_SENT_EVENT, onSent);
    };
  }, []);
  return state;
}
