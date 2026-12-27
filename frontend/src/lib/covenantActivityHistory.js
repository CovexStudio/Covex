import { useEffect, useState } from 'react';
import { apiUrl } from './apiBase.js';

const loading = { historyState:'loading', actions:[] };
const unavailable = { historyState:'unavailable', actions:[] };
const text = value => typeof value === 'string' ? value : '';
const integer = value => {
  const n = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value;
  return Number.isSafeInteger(n) && n >= 0 ? n : null;
};

export function activityAmount(value) {
  const n = typeof value === 'string' && /^-?\d+(?:\.\d{1,8})?$/.test(value) ? Number(value) : value;
  return Number.isFinite(n) && (n === 0 || Math.abs(n) >= 1e-8) ? n : null;
}

export function historyCount(state, size) {
  if (state === 'loading') return 'Checking';
  if (state === 'unavailable') return 'Unavailable';
  return state === 'partial' ? size + '+' : size;
}

export function historyNotice(state) {
  if (state === 'loading') return 'Checking activity…';
  if (state === 'unavailable') return 'Activity unavailable. Checking again shortly.';
  if (state === 'partial') return 'Only the latest 200 indexed events are included. Earlier events are omitted.';
  return '';
}

// Older servers returned actions without an envelope count or clipping flag.
// A missing amount (e.g. tier verification) is distinct from a recorded zero.
export function parseActivity(body, id) {
  if (!Array.isArray(body?.actions) || body.error || body.ok === false || body.success === false ||
      ('covenant_id' in body && body.covenant_id !== id) ||
      ('total' in body && body.total !== body.actions.length) ||
      ('truncated' in body && typeof body.truncated !== 'boolean') ||
      body.actions.some(row => !row || ![row.action,row.type,row.label].some(v => text(v).trim()))) return unavailable;
  const actions = body.actions.map(row => {
    const timestamp = integer(row.timestamp);
    return {
      action:text(row.action) || text(row.type) || text(row.label),
      label:text(row.label) || text(row.action) || text(row.type),
      detail:text(row.detail),
      address:text(row.address) || text(row.from) || text(row.creator) || text(row.bettor_addr),
      amount_kaspa:activityAmount('amount_kaspa' in row ? row.amount_kaspa : row.amount),
      timestamp:timestamp && timestamp <= 8640000000000 ? timestamp : null,
      daa_score:integer(row.daa_score),
    };
  });
  return { historyState:body.truncated ? 'partial' : 'ready', actions };
}

// The first read and all refreshes use one cancellation scope. Even if a
// transport finishes parsing a canceled response it cannot replace newer data.
export function watchActivity(id, interval, publish, request = globalThis.fetch) {
  let cancel;
  const tick = () => {
    cancel?.();
    const controller = new AbortController();
    const { signal } = controller;
    const timeout = setTimeout(() => {
      controller.abort();
      publish(unavailable);
    }, Math.min(interval, 10000));
    cancel = () => { clearTimeout(timeout); controller.abort(); };
    (async () => {
      try {
        const response = await request(apiUrl('/covenants/' + encodeURIComponent(id) + '/actions'), {
          signal, cache:'no-store', headers:{accept:'application/json'},
        });
        const next = response.ok ? parseActivity(await response.json(),id) : unavailable;
        if (!signal.aborted) publish(next);
      } catch {
        if (!signal.aborted) publish(unavailable);
      } finally { clearTimeout(timeout); }
    })();
  };
  tick();
  const timer = setInterval(tick, interval);
  return () => { clearInterval(timer); cancel(); };
}

export function useActivityHistory(id, nonce, interval) {
  const [snapshot, set] = useState(null);
  useEffect(() => {
    if (!id) return;
    return watchActivity(id,interval,result => set({id,nonce,result}));
  }, [id,nonce,interval]);
  return snapshot?.id === id && snapshot?.nonce === nonce ? snapshot?.result || loading : loading;
}
