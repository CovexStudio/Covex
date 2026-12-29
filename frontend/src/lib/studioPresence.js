// Header presence is a display hint only. Read keys from the existing gallery
// index, never file contents, project names or the previous revision. An empty
// visit must not create a database or leave a connection open during upgrades.
const database = 'covex.studio.local';
const change = 'covex:studio-designs';

const edits = new Set();

export function rememberEdit(id, active) {
  if (!/^local-[a-f0-9]{32}$/.test(id)) return;
  if (active) edits.add(id);
  else edits.delete(id);
  if (typeof window !== 'undefined') window.dispatchEvent(new Event('covex:studio-edits'));
}

async function savedIds(storage = globalThis.indexedDB) {
  if (!storage) return [];
  if (storage.databases && !(await storage.databases()).some(db => db.name === database)) return [];
  return new Promise((resolve, reject) => {
    const req = storage.open(database);
    let stopped = false;
    req.onupgradeneeded = () => req.transaction.abort();
    req.onerror = () => reject(req.error);
    req.onblocked = () => { stopped = true; resolve([]); };
    req.onsuccess = () => {
      const db = req.result;
      try {
        if (stopped || db.version !== 1) return resolve([]);
        const tx = db.transaction('index', 'readonly');
        const keys = tx.objectStore('index').getAllKeys();
        tx.oncomplete = () => resolve(keys.result);
        tx.onabort = () => reject(tx.error);
      } catch (error) { reject(error); }
      finally { db.close(); }
    };
  });
}

export async function visibleDesign(wallet, storage) {
  // A recoverable, unsaved tab edit survives a failed write or a deletion in
  // a sibling tab. Its ID stays in memory and uses the same visibility rule.
  const ids = await savedIds(storage).catch(() => []);
  if (!ids.length && !edits.size) return false;
  const { draftList, draftViewer } = await import('./draftVisibility.js');
  const viewer = draftViewer(wallet);
  const listed = id => draftList('design', [{id}], viewer)?.length === 1;
  return ids.some(listed) || Array.from(edits).some(listed);
}

function channel() {
  try { return typeof window !== 'undefined' && window.BroadcastChannel ? new window.BroadcastChannel(change) : null; }
  catch { return null; }
}

// The notification follows transaction completion. A failed quota check,
// revision conflict or interrupted delete cannot change the shortcut.
export function notifyDesignChange(value) {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event(change));
    const bus = channel();
    try { bus?.postMessage(null); } catch { /* Recheck when the tab regains focus. */ }
    finally { bus?.close(); }
  }
  return value;
}

export function watchDesignChange(update) {
  const bus = channel();
  if (bus) bus.onmessage = update;
  const storage = event => {
    if (!event.key || event.key.startsWith('covex.draft.visibility.v1.')) update();
  };
  window.addEventListener(change, update);
  window.addEventListener('focus', update);
  window.addEventListener('pageshow', update);
  window.addEventListener('storage', storage);
  return () => {
    bus?.close();
    window.removeEventListener(change, update);
    window.removeEventListener('focus', update);
    window.removeEventListener('pageshow', update);
    window.removeEventListener('storage', storage);
  };
}
