// removedPages.js. GET /api/explore/removed-pages is the server side list of
// pages Covex no longer shows: every covenant that is fully spent (Studio publishes included), and
// every page that is not a Studio publish once its coin is spent. The same answer carries honest
// notes for coins that are not Studio publishes and still hold KAS.
//
// 2026-12-16: the server decides from its Kaspa node, and while the node restarts the
// server cannot read any coin, so it answers 200 with an EMPTY or SHORT list (it never removes what it
// cannot prove spent). Treating that as "nothing is spent" brought old spent events back on Explore.
// A spent coin never becomes unspent again, so a removal, once proven, is kept:
//   - every answer is merged with REMOVED_FLOOR (ids proven spent when this build was made);
//   - the last complete answer is kept in this browser, and an answer that is empty, marked
//     incomplete, or shorter than that last complete answer is merged with it instead of replacing it.
// Only removals are kept. An event that still holds KAS is never in these lists, so it is never hidden.
import { createContext, useEffect, useState } from 'react';
import { apiUrl } from './apiBase.js';
import { REMOVED_FLOOR } from './removedPagesFloor.js';
import { explorePageKey } from './explorePageKey.js';

const STORE_KEY = 'covex.removedPages.v3';
const LEGACY_KEY = 'covex.removedPages.v2';

function noteMatches(key, prefix) {
  const [hash, output] = key.split(':');
  const [start, expected] = prefix.split(':');
  return output === expected && hash.startsWith(start);
}

export function parseRemovedPages(body) {
  if (!body || body.success === false || !Array.isArray(body.removed) ||
      (body.network !== undefined && body.network !== 'mainnet')) return null;
  const removed = new Set();
  let valid = true;
  for (const row of body.removed) {
    if (row?.network !== undefined && row.network !== 'mainnet') { valid = false; continue; }
    const ids = Array.isArray(row?.ids) && row.ids.length ? row.ids : [row?.id];
    for (const id of ids) {
      const point = explorePageKey(id);
      if (point) removed.add(point.key);
      else valid = false;
    }
  }
  const notes = [];
  for (const n of Array.isArray(body.notes) ? body.notes : []) {
    if (n?.network !== undefined && n.network !== 'mainnet') continue;
    const point = explorePageKey(n?.id, undefined, true);
    if (point && typeof n.note === 'string' && n.note.trim()) notes.push({ id:point.key, note:n.note.trim() });
  }
  // Invalid entries cannot make an incomplete answer replace known removals.
  const complete = valid && body.complete !== false && body.studio_complete !== false && removed.size > 0;
  return { removed, notes, complete, authoritative:complete && body.complete === true };
}

function readStored() {
  // v2 discarded every suffix. It and the bundled historical floor can
  // establish only the original bare IDs and their :0 aliases.
  for (const key of [STORE_KEY, LEGACY_KEY]) {
    try {
      const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(key) : null;
      const v = raw ? JSON.parse(raw) : null;
      if (!Array.isArray(v?.ids) || (v.network !== undefined && v.network !== 'mainnet')) continue;
      const ids = new Set();
      for (const id of v.ids) {
        const point = explorePageKey(id);
        if (point && (key === STORE_KEY || point.key === point.hash)) ids.add(point.key);
      }
      if (ids.size) return ids;
    } catch { /* try the previous format */ }
  }
  return null;
}

function writeStored(set) {
  try {
    if (typeof localStorage === 'undefined') return;
    const ids = [...set], at = Date.now();
    localStorage.setItem(STORE_KEY, JSON.stringify({network:'mainnet', ids, at}));
    // Do not hand nonzero keys to an older tab that strips their suffix.
    localStorage.setItem(LEGACY_KEY, JSON.stringify({ids:ids.filter(id => !id.includes(':')), at}));
  } catch { /* private mode or full storage: the floor still applies */ }
}

/**
 * Merge a fresh parsed answer with what is already proven spent. `known` is the last complete answer
 * (a Set or null). Returns { state, good } where good says the fresh answer was complete and may
 * become the new `known`.
 */
export function mergeRemovedPages(fresh, known, floor = REMOVED_FLOOR) {
  const removed = new Set();
  for (const id of floor) {
    const point = explorePageKey(id);
    if (point) removed.add(point.key);
  }
  const knownSize = known ? known.size : 0;
  // A fully read answer replaces `known` even when shorter: a Studio coin newly indexed as
  // continuing leaves the list. Anything less is merged with `known` (node restart protection).
  const good = !!fresh && fresh.complete && (fresh.authoritative === true || fresh.removed.size >= knownSize);
  if (fresh) for (const id of fresh.removed) removed.add(id);
  if (!good && known) for (const id of known) removed.add(id);
  const keys = [...removed];
  const notes = (fresh ? fresh.notes : []).filter(n => !keys.some(id => noteMatches(id, n.id)));
  return { state: { removed, notes, partial: !good }, good };
}

export function isRemovedPage(state, ids) {
  if (!state?.removed) return false;
  return (Array.isArray(ids) ? ids : [ids]).some((id) => state.removed.has(explorePageKey(id)?.key));
}

export function noteFor(state, ids) {
  if (!state) return '';
  for (const id of Array.isArray(ids) ? ids : [ids]) {
    const b = explorePageKey(id)?.key;
    if (!b) continue;
    const hit = state.notes.find((n) => noteMatches(b, n.id));
    if (hit) return hit.note;
  }
  return '';
}

let cached = null;
let cachedAt = 0;
let pending = null;
let known = null; // last complete answer (ids), from this tab or this browser
// Kept in memory for a short while only, so an event whose last coin is spent drops out by itself.
const FRESH_MS = 30000;

/** Test hook: forget the in-memory answers. */
export function resetRemovedPagesForTest() { cached = null; cachedAt = 0; pending = null; known = null; }

/**
 * The Explore answer carries the same removed pages answer. Merge it exactly like a fetched one, so
 * the rest of the page reads it from memory instead of asking again.
 */
export function acceptRemovedPagesBody(body) {

  if (!known) known = readStored();
  const fresh = parseRemovedPages(body);
  const { state, good } = mergeRemovedPages(fresh, known);
  if (good) { known = fresh.removed; writeStored(known); }
  cached = state;
  cachedAt = good ? Date.now() : Date.now() - FRESH_MS + 5000;
  return state;
}

// The broad removal filter includes historical and partial data. Proof
// for a specific template output is deliberately narrower and transient.
// Never promote a Studio ID, a genesis alias or a browser cache to proof.
export function verifiedTemplateIds(body, parsed = parseRemovedPages(body)) {
  const ids = new Set();
  if (!parsed?.authoritative || body?.success !== true || body.error || body.degraded || body.node_read === false ||
      body.failed_reads !== 0 || body.kept_from_last_complete !== 0 ||
      (body.studio_complete !== undefined && body.studio_complete !== true)) return ids;
  for (const row of body.removed) {
    if (row?.source === 'event_template' && typeof row.id === 'string' &&
        /^[a-f0-9]{64}$/.test(row.id) && Array.isArray(row.ids) &&
        row.ids.length === 2 && row.ids[0] === row.id) ids.add(row.id);
  }
  return ids;
}

export const TemplateRead = createContext(null);

export function fetchRemovedPages(verify = false) {
  if (!verify && cached && Date.now() - cachedAt < FRESH_MS) return Promise.resolve(cached);
  if (!known) known = readStored();
  if (!pending) {
    const started = Date.now();
    // Include the body read. A stalled stream must not block later checks
    // or supply a late answer after the request has timed out.
    const controller = new AbortController();
    let timeout;
    const deadline = new Promise(resolve => {
      timeout = setTimeout(() => {
        resolve(null);
        controller.abort();
      }, 12000);
    });
    const read = async () => {
      const response = await fetch(apiUrl('/explore/removed-pages'), {
        cache: 'no-store', headers: { accept: 'application/json' }, signal: controller.signal,
      });
      return response.ok ? response.json() : null;
    };
    pending = Promise.race([read(), deadline])
      .catch(() => null)
      .then((b) => {
        const fresh = parseRemovedPages(b);
        const { state, good } = mergeRemovedPages(fresh, known);
        if (good) { known = fresh.removed; writeStored(known); }
        cached = state;
        // A partial answer is asked again sooner, so the list catches up once the node is back.
        cachedAt = good ? Date.now() : Date.now() - FRESH_MS + 5000;
        // Do not store these IDs in cached, known or browser storage.
        return { ...state, checkedAt:started, spentTemplates:verifiedTemplateIds(b, fresh) };
      })
      .finally(() => { clearTimeout(timeout); pending = null; });
  }
  return pending;
}

export function useRemovedPages(templateId = '') {
  const [state, setState] = useState(cached);
  const [attempt, retry] = useState(0);
  useEffect(() => {
    let alive = true;
    let expiry;
    const read = () => fetchRemovedPages(!!templateId).then(s => {
      if (!alive) return;
      if (!templateId) { setState(s); return; }
      clearTimeout(expiry);
      const age = Date.now() - s.checkedAt;
      const spent = age >= 0 && age < 120000 && s.spentTemplates?.has(templateId);
      setState({ ...s, templateId, attempt, spent });
      if (spent) expiry = setTimeout(() => setState(prev => ({ ...prev, spent:false })), 120000 - age);
    });
    read();
    const t = setInterval(() => { if (typeof document === 'undefined' || !document.hidden) read(); }, 60000);
    return () => { alive = false; clearInterval(t); clearTimeout(expiry); };
  }, [templateId, attempt]);
  if (!templateId) return state;
  return {
    ...state,
    checking:state?.templateId !== templateId,
    spent:state?.templateId === templateId && state.attempt === attempt && state.spent === true,
    refresh:() => retry(n => n + 1),
  };
}
