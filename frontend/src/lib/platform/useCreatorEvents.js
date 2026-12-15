// useCreatorEvents.js: the listed events deployed from Studio, each with its coins, as rows for
// Explore's one events list (see creatorEvents.js). The server lists only events whose deployed UI
// passed review; the shared sort places them.
import { useEffect, useState } from 'react';
import { listProjects, getInstances } from './api.js';
import { creatorEventRow, eventListNote, isListedStudioEvent } from './creatorEvents.js';
import { fetchRemovedPages, isRemovedPage } from '../removedPages.js'; // owner t277u

export function useCreatorEvents() {
  const [state, setState] = useState({ rows: [], loading: true });
  useEffect(() => {
    let alive = true;
    const load = async (first) => {
      try {
        // Owner t272u: the server lists only Studio publishes. Owner t271u: an old hidden flag never hides one.
        const projects = (await listProjects()).filter(isListedStudioEvent);
        const read = await Promise.all(projects.slice(0, 200).map(async (p) => {
          const instances = await getInstances(p.id).catch(() => null);
          return creatorEventRow(p, instances || []);
        }));
        // Owner t277u: a Studio event whose coins are all spent shows no cover and no event anywhere. The
        // server decides from the node's unspent set (GET /explore/removed-pages) and never removes an
        // event when the node cannot be read, so a live event is not lost because of a read error.
        const removed = await fetchRemovedPages();
        const rows = read.filter((r) => !isRemovedPage(removed, [r.project?.id]));
        for (const r of rows) r.spent = false;
        const all = rows.map((r) => r.project);
        for (const r of rows) {
          r.listNote = eventListNote(r, all, r.spent);
          r.replaced = !!r.listNote && /Replaced by a newer version/.test(r.listNote);
        }
        if (alive) setState({ rows, loading: false });
      } catch {
        if (alive && first) setState({ rows: [], loading: false });
      }
    };
    load(true);
    // Owner t263u: the numbers on the cards (locked KAS and the rest) follow the chain, once a minute while the tab is visible.
    const t = window.setInterval(() => { if (!document.hidden) load(false); }, 60000);
    return () => { alive = false; window.clearInterval(t); };
  }, []);
  return state;
}
