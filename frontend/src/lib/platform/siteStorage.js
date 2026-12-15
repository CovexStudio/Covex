// siteStorage.js (runtime stream, gap audit 2026-12-10 G3). Storage for one event site, kept by the
// Covex page in this browser. The site's frame has an opaque origin, so its own localStorage and
// IndexedDB are closed. This store is the replacement: one IndexedDB database of the Covex page
// ("covex-site-storage"), separate from every Covex and wallet store, where each event's values sit
// under its own event id. The site reaches it only through the bridge and only ever names a key;
// the event id is added here, so one event can never read or change another event's values, and
// nothing in it is visible to covex.studio code that reads its own stores.
// Values are text, numbers, booleans, plain JSON, or bytes (Uint8Array or ArrayBuffer).

export const SITE_STORE_DB = 'covex-site-storage';
export const SITE_STORE_MAX_KEY = 200;
export const SITE_STORE_MAX_VALUE = 8 * 1024 * 1024;
export const SITE_STORE_MAX_TOTAL = 50 * 1024 * 1024;
export const SITE_STORE_MAX_KEYS = 5000;
const KEY_RE = /^[\x20-\x7e]{1,200}$/;

export const siteKeyProblem = (k) => (typeof k === 'string' && KEY_RE.test(k) ? '' : 'a key of 1 to 200 plain characters');

/** Size in bytes of a stored value, or -1 when the value is not one that can be kept. */
export function siteValueSize(v) {
  if (v === null || typeof v === 'boolean' || typeof v === 'number') return 8;
  if (typeof v === 'string') return v.length * 2;
  if (v instanceof ArrayBuffer) return v.byteLength;
  if (ArrayBuffer.isView(v)) return v.byteLength;
  if (typeof v === 'object') {
    try { const s = JSON.stringify(v); return s === undefined ? -1 : s.length * 2; } catch { return -1; }
  }
  return -1;
}

export const siteValueProblem = (v) => {
  const n = siteValueSize(v);
  if (n < 0) return 'text, a number, true or false, plain JSON or bytes';
  if (n > SITE_STORE_MAX_VALUE) return `a value up to ${SITE_STORE_MAX_VALUE / 1048576} MB`;
  return '';
};

function clean(v) {
  if (v instanceof ArrayBuffer) return new Uint8Array(v.slice(0));
  if (ArrayBuffer.isView(v)) return new Uint8Array(v.buffer.slice(v.byteOffset, v.byteOffset + v.byteLength));
  if (v && typeof v === 'object') return JSON.parse(JSON.stringify(v));
  return v;
}

/** A tiny in-memory backend with the same shape as the IndexedDB one (tests, private windows). */
export function memoryBackend() {
  const m = new Map();
  return {
    async get(k) { return m.has(k) ? m.get(k) : undefined; },
    async put(k, v) { m.set(k, v); },
    async del(k) { m.delete(k); },
    async entries(prefix) { return [...m.entries()].filter(([k]) => k.startsWith(prefix)); },
  };
}

/** The IndexedDB backend of the Covex page. Falls back to memory when IndexedDB is closed. */
export function idbBackend(idb = globalThis.indexedDB) {
  if (!idb) return memoryBackend();
  let dbp = null;
  const db = () => {
    if (!dbp) {
      dbp = new Promise((resolve, reject) => {
        const r = idb.open(SITE_STORE_DB, 1);
        r.onupgradeneeded = () => { r.result.createObjectStore('kv'); };
        r.onsuccess = () => resolve(r.result);
        r.onerror = () => reject(r.error || new Error('This browser would not open event storage.'));
      });
    }
    return dbp;
  };
  const tx = async (mode, fn) => {
    const d = await db();
    return new Promise((resolve, reject) => {
      const t = d.transaction('kv', mode);
      const out = fn(t.objectStore('kv'));
      t.oncomplete = () => resolve(out.result);
      t.onerror = () => reject(t.error || new Error('Event storage failed.'));
      t.onabort = () => reject(t.error || new Error('Event storage is full or blocked.'));
    });
  };
  return {
    get: (k) => tx('readonly', (s) => s.get(k)),
    put: (k, v) => tx('readwrite', (s) => s.put(v, k)),
    del: (k) => tx('readwrite', (s) => s.delete(k)),
    async entries(prefix) {
      const d = await db();
      return new Promise((resolve, reject) => {
        const out = [];
        const range = globalThis.IDBKeyRange.bound(prefix, `${prefix}\uffff`);
        const c = d.transaction('kv', 'readonly').objectStore('kv').openCursor(range);
        c.onsuccess = () => { const cur = c.result; if (cur) { out.push([cur.key, cur.value]); cur.continue(); } else resolve(out); };
        c.onerror = () => reject(c.error);
      });
    },
  };
}

/**
 * Bridge handlers for one event. projectId: the event id (from the Covex page, never the site).
 * scope: 'live' on the event page, 'preview' in Studio, so a draft never touches real values.
 */
export function siteStorageHandlers({ projectId, scope = 'live', backend = idbBackend() }) {
  const pre = `${scope}:${String(projectId).toLowerCase()}\u0000`;
  const all = async () => (await backend.entries(pre)).map(([k, v]) => [k.slice(pre.length), v]);
  const used = (list) => list.reduce((n, [k, v]) => n + k.length * 2 + Math.max(0, siteValueSize(v)), 0);
  return {
    'storage.get': async ({ key }) => {
      const v = await backend.get(pre + key);
      return v === undefined ? { found: false, value: null } : { found: true, value: v };
    },
    'storage.set': async ({ key, value }) => {
      const list = (await all()).filter(([k]) => k !== key);
      if (list.length + 1 > SITE_STORE_MAX_KEYS) throw new Error(`storage.set: at most ${SITE_STORE_MAX_KEYS} keys.`);
      if (used(list) + key.length * 2 + siteValueSize(value) > SITE_STORE_MAX_TOTAL) throw new Error(`storage.set: this event keeps at most ${SITE_STORE_MAX_TOTAL / 1048576} MB in this browser.`);
      await backend.put(pre + key, clean(value));
      return true;
    },
    'storage.delete': async ({ key }) => { await backend.del(pre + key); return true; },
    'storage.keys': async () => (await all()).map(([k]) => k),
    'storage.clear': async () => { for (const [k] of await all()) await backend.del(pre + k); return true; },
    // Text values only, for the kit's localStorage stand-in (read once when the site starts).
    'storage.text': async () => {
      const out = {};
      let n = 0;
      for (const [k, v] of await all()) {
        if (typeof v !== 'string' || !k.startsWith('ls:')) continue;
        n += v.length;
        if (n > 5 * 1024 * 1024) break;
        out[k.slice(3)] = v;
      }
      return out;
    },
    'storage.estimate': async () => { const l = await all(); return { used: used(l), quota: SITE_STORE_MAX_TOTAL, keys: l.length }; },
  };
}
