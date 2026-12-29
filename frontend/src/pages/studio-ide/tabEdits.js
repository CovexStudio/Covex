import { rememberEdit } from '../../lib/studioPresence.js';
import { loadDesign } from '../../lib/platform/studioDraftProject.js';
import { editQueue } from './localEdits.js';

// A router transition does not unload the document. Keep only the dirty
// snapshot in this tab, never in Web Storage or another project's record.
const pending = new Map();
const listeners = new Set();

export function watchTabEdits(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function pendingProjects() {
  return Array.from(pending.keys(),id=>({id, inTab:true}));
}
function warnBeforeUnload(event) {
  if (!pending.size) return;
  event.preventDefault();
  event.returnValue = true;
}

export function hasTabEdits(id) {
  return pending.has(id);
}

export function releaseTabEdits(id, design) {
  if (pending.get(id)?.design !== design) return false;
  pending.delete(id);
  rememberEdit(id, false);
  for (const listener of listeners) listener();
  if (!pending.size) globalThis.removeEventListener?.('beforeunload', warnBeforeUnload);
  return true;
}

export async function openTabDesign(id, read = loadDesign) {
  // A commit that finishes during Back must win before reading its revision.
  const held = pending.get(id);
  if (held) await held.settled;
  let row, unreadable=false;
  try { row = await read(id); }
  catch (error) { if (!pending.has(id)) throw error; unreadable=true; }
  const dirty = pending.get(id);
  if (!dirty) return row;
  const { design, revision, state } = dirty;
  const same = row?.revision === revision;
  return { id, design, revision, review: same ? row.review : undefined,
    interrupted: unreadable ? 'unreadable' : !row ? 'missing' : same ? state : 'conflict' };
}

export function tabEditQueue(initial, report, persist) {
  const { id } = initial;
  let design = initial.design;
  const queue = editQueue(id, initial, state => {
    const held = pending.get(id);
    if (held && held.design === design) {
      if (state === 'saved') releaseTabEdits(id, design);
      else {
        held.state = state;
        held.revision = queue.revision();
      }
    }
    report(state);
  }, persist);
  return {
    ...queue,
    change(next) {
      design = next;
      if (!pending.size) globalThis.addEventListener?.('beforeunload', warnBeforeUnload);
      const previous = pending.get(id);
      pending.set(id, { design, revision: queue.revision(), state: previous?.state || 'saving' });
      queue.change(next);
      pending.get(id).settled = queue.settled();
      if (!previous) {
        rememberEdit(id, true);
        for (const listener of listeners) listener();
      }
    },
    retry() {
      const result = queue.retry();
      const held = pending.get(id);
      if (held?.design === design) held.settled = result;
      return result;
    },
  };
}
