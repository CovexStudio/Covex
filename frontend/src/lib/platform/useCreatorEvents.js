// useCreatorEvents.js: the listed events deployed from Studio, each with its coins, as rows for
// Explore's one events list (see creatorEvents.js). The server lists only events whose deployed UI
// passed review; the shared sort places them.
import { useEffect, useState } from 'react';
import { sha256Hex } from './codec.js';
import { readEventHoldings } from './eventCoins.js';
import { snapshotStatus } from '../discoveryObservation.js';
import { listProjects, getInstancesFull, coverUrl, getExploreBundle, getExploreCovers, setCoverData } from './api.js';
import { isSvgCover, prefetchCovers, primeSvgCover } from './movingCover.js';
import { childSompi, childRows, withChildSompi } from './childCoins.js';
import { readAddressTargets, ownAddressCoins, extraAddressSompi } from './eventAddressCoins.js';
import { apiUrl } from '../apiBase.js';
import { creatorEventRow, eventListNote, isListedStudioEvent } from './creatorEvents.js';
import { fetchRemovedPages, isRemovedPage, acceptRemovedPagesBody } from '../removedPages.js';

/** True when an instance read lists followed coins and none of them is unspent . */
export function looksUnread(got) {
  const ins = (got && Array.isArray(got.instances)) ? got.instances : [];
  // An event whose followed coins are all spent can still hold KAS in live child coins (Drift Isles:
  // its root is spent and two live coins descend from it). That read is a real answer, not a node
  // that could not read, so it is not retried or replaced by an older cached read.
  const kids = got && got.children;
  if (kids && kids.complete === true && Array.isArray(kids.coins) && kids.coins.length > 0) return false;
  return ins.length > 0 && !ins.some((i) => i && i.unspent === true);
}

// Keep cover prefetches and coin reads within the same batch the server
// supplies. Older servers can cap the list without a total, so a full first
// slice alone cannot prove there are no further listings.
export function cardWindow(listed) {
  const eligible = new Map();
  for (const project of listed) {
    if (isListedStudioEvent(project) && /^[a-f0-9]{64}$/.test(project.id) && !eligible.has(project.id)) {
      eligible.set(project.id, project);
    }
  }
  const all = [...eligible.values()];
  return { projects: all.slice(0, 200), remaining: all.slice(200), cardLimit: all.length >= 200, truncated: all.length > 200 };
}

export function useCreatorEvents() {
  const [state, setState] = useState({ rows: [], loading: true, failed: false });
  useEffect(() => {
    let alive = true;
    let activeRead;
    // A coin read that fails (a busy moment, a 429) is tried again, then falls back to the last good
    // read, so a card never shows 0 KAS for an event that holds KAS.
    // while the server's Kaspa node restarts, the server answers 200 with every coin marked
    // spent (it could not read the node). A read where no followed coin is unspent, for an event the
    // removed list does not prove spent, is treated as unread: tried again, then the last good read
    // (this tab, or this browser) is used, and with none the card shows no figure rather than 0 KAS.
    const last = new Map();
    const STORE = 'covex.eventCoins.v1';
    const stored = (() => { try { return JSON.parse(localStorage.getItem(STORE) || '{}') || {}; } catch { return {}; } })();
    const keep = (id, got) => {
      // A retry can reuse a prior card estimate. Never persist output
      // observations for a future session or let a fallback look fresh.
      const cached=Array.isArray(got.instances)?{...got,instances:got.instances.map(row=>{
        if(!row?.observation)return row;
        const copy={...row};
        delete copy.observation;
        return copy;
      })}:got;
      last.set(id, cached);
      try {
        const s = JSON.stringify(cached);
        if (s.length < 60000) { stored[id] = cached; localStorage.setItem(STORE, JSON.stringify(stored)); }
      } catch { /* storage full or blocked: the in-tab copy still applies */ }
    };
    const wait = (ms) => new Promise((r) => { window.setTimeout(r, ms); });
    let coversKey = '';
    // Explore batch: the first read of each event comes from the one Explore answer. Only an event
    // whose read there looks unread (or is missing) is asked again on its own, with the same retries.
    const coinsOf = async (id, provenSpent, batched, request) => {
      let seen = null;
      for (const ms of [0, 900, 2400]) {
        if (ms) await wait(ms);
        if (!alive || request.signal.aborted) return {got:null, unread:true};
        const first = ms === 0 && batched && Array.isArray(batched.instances) ? { ...batched, instances: batched.instances } : null;
        const got = first || await getInstancesFull(id, request).catch(() => null);
        if (!alive || request.signal.aborted) return {got:null, unread:true};
        if (!got) continue;
        if (provenSpent || !looksUnread(got)) { keep(id, got); return { got, received:Date.now() }; }
        seen = got;
      }
      const prev = last.get(id) || stored[id] || null;
      if (prev) return { got: prev, fromCache:true };
      return { got: seen, unread: true };
    };
    let loading = false;
    const load = async (first) => {
      if (loading || !alive || document.hidden) return;
      loading = true;
      const controller = new AbortController();
      activeRead = controller;
      const request = {signal: controller.signal};
      // WebKit can reject a pending fetch before pagehide during a second
      // navigation. Cancel only this read, without prompting or blocking exit.
      const cancelRead = () => controller.abort();
      window.addEventListener('beforeunload', cancelRead, {once:true, signal:controller.signal});
      try {
        // the server lists only Studio publishes. an old hidden flag never hides one.
        // Explore batch: one answer with the list, the removed pages and every event's coin read; if it
        // fails, the per event reads below are used as before.
        const bundle = await getExploreBundle(request).catch(() => null);
        if (!alive || controller.signal.aborted || document.hidden) return;
        const okBundle = !!(bundle && Array.isArray(bundle.projects) && bundle.instances && typeof bundle.instances === 'object');
        // Some engines reject the pending fetch just before pagehide. Yield
        // before starting additional network work on a page that may be closing.
        if (!okBundle) {
          await wait(100);
          if (!alive || controller.signal.aborted || document.hidden) return;
        }
        const [listed, removed] = okBundle
          ? [bundle.projects, acceptRemovedPagesBody(bundle.removed)]
          : await Promise.all([listProjects({}, request), fetchRemovedPages()]);
        if (!alive || controller.signal.aborted || document.hidden) return;
        if (okBundle && bundle.covers_key && bundle.covers_key !== coversKey) {
          // Every passed cover in one answer, before the cards draw, so no card asks for its own cover.
          const got = await Promise.race([getExploreCovers(bundle.covers_key, request).catch(() => null), wait(5000).then(() => null)]);
          if (!alive || controller.signal.aborted || document.hidden) return;
          if (got && got.covers) {
            setCoverData(got.covers);
            coversKey = bundle.covers_key;
            for (const p of listed) {
              const c = got.covers[p.id];
              if (!c || !isSvgCover(p.cover) || c.sha256 !== String(p.cover?.sha256 || '')) continue;
              try {
                const bytes = Uint8Array.from(atob(c.data), ch => ch.charCodeAt(0));
                if (sha256Hex(bytes) === c.sha256) primeSvgCover(coverUrl(p), new TextDecoder().decode(bytes));
              } catch { /* the card reads it itself */ }
            }
          }
        }
        const { projects, remaining } = cardWindow(listed);
        // cc92: the covers are read now, while the coin reads run and the grid waits,
        // so the cards open with their real covers instead of the Covex art.
        try { prefetchCovers(projects.map((p) => ({ url: coverUrl(p), svg: isSvgCover(p.cover) }))); } catch { /* cards read their own covers */ }
        // The bundle lists every project, but only the first 200 have guaranteed
        // coin and cover batches. Index the rest without starting an unbounded
        // set of follow-up requests or assigning them a made-up balance.
        const read = await Promise.all([...projects,...remaining].map(async (p,index) => {
          const batched = okBundle ? bundle.instances[p.id] : null;
          const { got, unread, fromCache, received } = index < projects.length
            ? await coinsOf(p.id, isRemovedPage(removed, [p.id]), batched, request)
            : { got:batched, unread:!batched, received:Date.now() };
          // The card counts the event's unspent child coins (ticket stubs, entry
          // deposits) the server reads from its node, so it shows all the KAS the covenant holds.
          const row = withChildSompi(creatorEventRow(p, (got && got.instances) || []), childSompi(got));
          row.snapshot = snapshotStatus(p.id,got,fromCache,received);
          const observation = readEventHoldings(got, Date.now(), p);
          if (unread || fromCache || row.snapshot.problem || !observation.complete ||
              observation.value > BigInt(Number.MAX_SAFE_INTEGER)) row.coinsUnread = true;
          // The number of child coins, so the card's coins figure counts them too.
          const kids = got && got.children && Number(got.children.count);
          if (kids > 0) row.child_coins = kids;
          row.childRows = childRows(got);
          return row;
        }));
        // Coins at the event's own contract addresses that the registry does not follow (a stateless
        // fee vault), attributed to this event only, so the card shows the same locked figure as the
        // Details "Locked now" (see eventAddressCoins.js).
        if (read.length && alive && !controller.signal.aborted) {
          const fetchJson = async (path, signal) => {
            const r = await fetch(apiUrl(path), { signal, headers: { accept: 'application/json' }, cache: 'no-store' });
            if (!r.ok) throw new Error(String(r.status));
            return r.json();
          };
          const projects = read.map((r) => r.project);
          const atById = await readAddressTargets(projects, fetchJson, controller.signal);
          if (!alive || controller.signal.aborted) return;
          for (const r of read) {
            if (r.coinsUnread) continue;
            const own = ownAddressCoins(r.project, atById.get(r.project?.id), r.instances, projects);
            if (own === null) { r.coinsUnread = true; continue; }
            const extra = extraAddressSompi(own, [...(Array.isArray(r.instances) ? r.instances : []), ...(r.childRows || [])]);
            if (extra > 0n) {
              const sompi = BigInt(r.sompi || 0) + extra;
              r.sompi = Number(sompi);
              r.tvl_kas = Number(sompi) / 1e8;
            }
          }
        }
        // a Studio event whose coins are all spent shows no cover and no event anywhere. The
        // server decides from the node's unspent set (GET /explore/removed-pages) and never removes an
        // event when the node cannot be read, so a live event is not lost because of a read error.
        const rows = read.filter((r) => !isRemovedPage(removed, [r.project?.id]));
        for (const r of rows) r.spent = false;
        const all = rows.map((r) => r.project);
        for (const r of rows) {
          r.listNote = eventListNote(r, all, r.spent);
          r.replaced = !!r.listNote && /Replaced by a newer version/.test(r.listNote);
        }
        if (alive && !controller.signal.aborted) setState({ rows, loading: false, failed: false });
      } catch {
        // failed: the list could not be read, so a count taken from it would be wrong.
        if (controller.signal.aborted) return;
        if (alive && first) setState({ rows: [], loading: false, failed: true });
        else if (alive) setState((prev) => ({ ...prev, loading: false, failed: true,
          rows:prev.rows.map(row=>({...row,coinsUnread:true,snapshot:snapshotStatus(row.project.id,null,true)})),
        }));
      } finally {
        window.removeEventListener('beforeunload', cancelRead);
        if (activeRead === controller) { activeRead = null; loading = false; }
      }
    };
    // A discarded page must never start the per-project fallback. On
    // history restoration start with a fresh request and fresh coin data.
    const suspend = () => {
      activeRead?.abort();
      activeRead = null;
      loading = false;
    };
    const resume = () => { if (!document.hidden) load(false); };
    const restore = event => { if (event.persisted) resume(); };
    window.addEventListener('pagehide', suspend);
    window.addEventListener('pageshow', restore);
    document.addEventListener('visibilitychange', resume);
    load(true);
    // the numbers on the cards (locked KAS and the rest) follow the chain, once a minute while the tab is visible.
    const t = window.setInterval(() => { if (!document.hidden) load(false); }, 60000);
    return () => {
      alive = false;
      suspend();
      window.removeEventListener('pagehide', suspend);
      window.removeEventListener('pageshow', restore);
      window.clearInterval(t);
      document.removeEventListener('visibilitychange', resume);
    };
  }, []);
  return state;
}
