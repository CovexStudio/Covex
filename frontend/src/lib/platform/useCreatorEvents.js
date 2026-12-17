// useCreatorEvents.js: the listed events deployed from Studio, each with its coins, as rows for
// Explore's one events list (see creatorEvents.js). The server lists only events whose deployed UI
// passed review; the shared sort places them.
import { useEffect, useState } from 'react';
import { listProjects, getInstancesFull, coverUrl } from './api.js';
import { isSvgCover, prefetchCovers } from './movingCover.js';
import { childSompi, withChildSompi } from './childCoins.js';
import { creatorEventRow, eventListNote, isListedStudioEvent } from './creatorEvents.js';
import { fetchRemovedPages, isRemovedPage } from '../removedPages.js';

/** True when an instance read lists followed coins and none of them is unspent . */
export function looksUnread(got) {
  const ins = (got && Array.isArray(got.instances)) ? got.instances : [];
  return ins.length > 0 && !ins.some((i) => i && i.unspent === true);
}

export function useCreatorEvents() {
  const [state, setState] = useState({ rows: [], loading: true, failed: false });
  useEffect(() => {
    let alive = true;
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
      last.set(id, got);
      try {
        const s = JSON.stringify(got);
        if (s.length < 60000) { stored[id] = got; localStorage.setItem(STORE, JSON.stringify(stored)); }
      } catch { /* storage full or blocked: the in-tab copy still applies */ }
    };
    const wait = (ms) => new Promise((r) => { window.setTimeout(r, ms); });
    const coinsOf = async (id, provenSpent) => {
      let seen = null;
      for (const ms of [0, 900, 2400]) {
        if (ms) await wait(ms);
        const got = await getInstancesFull(id).catch(() => null);
        if (!got) continue;
        if (provenSpent || !looksUnread(got)) { keep(id, got); return { got }; }
        seen = got;
      }
      const prev = last.get(id) || stored[id] || null;
      if (prev) return { got: prev };
      return { got: seen, unread: true };
    };
    const load = async (first) => {
      try {
        // the server lists only Studio publishes. an old hidden flag never hides one.
        const [listed, removed] = await Promise.all([listProjects(), fetchRemovedPages()]);
        const projects = listed.filter(isListedStudioEvent);
        // cc92: the covers are read now, while the coin reads run and the grid waits,
        // so the cards open with their real covers instead of the Covex art.
        try { prefetchCovers(projects.map((p) => ({ url: coverUrl(p), svg: isSvgCover(p.cover) }))); } catch { /* cards read their own covers */ }
        const read = await Promise.all(projects.slice(0, 200).map(async (p) => {
          const { got, unread } = await coinsOf(p.id, isRemovedPage(removed, [p.id]));
          // The card counts the event's unspent child coins (ticket stubs, entry
          // deposits) the server reads from its node, so it shows all the KAS the covenant holds.
          const row = withChildSompi(creatorEventRow(p, (got && got.instances) || []), childSompi(got));
          if (unread) row.coinsUnread = true;
          // The number of child coins, so the card's coins figure counts them too.
          const kids = got && got.children && Number(got.children.count);
          if (kids > 0) row.child_coins = kids;
          return row;
        }));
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
        if (alive) setState({ rows, loading: false, failed: false });
      } catch {
        // failed: the list could not be read, so a count taken from it would be wrong.
        if (alive && first) setState({ rows: [], loading: false, failed: true });
        else if (alive) setState((prev) => ({ ...prev, failed: true }));
      }
    };
    load(true);
    // the numbers on the cards (locked KAS and the rest) follow the chain, once a minute while the tab is visible.
    const t = window.setInterval(() => { if (!document.hidden) load(false); }, 60000);
    return () => { alive = false; window.clearInterval(t); };
  }, []);
  return state;
}
