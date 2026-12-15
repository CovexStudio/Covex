// viewerStore.js (Studio phase 2). A small key and value store a creator site can use for its own
// notes about one viewer, such as a board theme or a chosen name. The sandboxed site has an opaque
// origin, so it cannot use localStorage; the Covex page keeps the values for it, in this browser,
// under the project and the viewer (the connected wallet address, or "guest" with none).
// Values are plain text. Nothing here is a vault: never store keys or secrets (session keys and
// secrets have their own methods).

export const STORE_MAX_KEY = 64;
export const STORE_MAX_VALUE = 16 * 1024;
export const STORE_MAX_KEYS = 64;
export const STORE_MAX_TOTAL = 128 * 1024;
const KEY_OK = /^[A-Za-z0-9._:-]{1,64}$/;
const PREFIX = 'cvx.viewer.v1';

export const storeKeyProblem = (k) => (typeof k === 'string' && KEY_OK.test(k) ? '' : 'key of 1 to 64 letters, digits, dot, dash, colon or underscore');
export const storeValueProblem = (v) => (typeof v === 'string' && v.length <= STORE_MAX_VALUE ? '' : `value must be text up to ${STORE_MAX_VALUE / 1024} KB`);

const slot = (projectId, viewer) => `${PREFIX}:${String(projectId).toLowerCase()}:${String(viewer || 'guest').toLowerCase()}`;

function readAll(storage, name) {
  try {
    const o = JSON.parse(storage.getItem(name) || '{}');
    return o && typeof o === 'object' && !Array.isArray(o) ? o : {};
  } catch { return {}; }
}
function writeAll(storage, name, o) {
  try { storage.setItem(name, JSON.stringify(o)); } catch { throw new Error('This browser would not keep the value (storage is full or blocked).'); }
}

/**
 * Handlers for the bridge. getViewer() returns the viewer id (wallet address or ''), so a store
 * follows the wallet that is connected now. storage defaults to window.localStorage of the page.
 */
export function storeHandlers({ projectId, getViewer, storage = globalThis.localStorage }) {
  const name = () => slot(projectId, getViewer());
  return {
    'store.get': async ({ key }) => {
      const all = readAll(storage, name());
      return Object.prototype.hasOwnProperty.call(all, key) ? { value: all[key] } : null;
    },
    'store.set': async ({ key, value }) => {
      const n = name();
      const all = readAll(storage, n);
      const next = { ...all, [key]: value };
      if (Object.keys(next).length > STORE_MAX_KEYS) throw new Error(`store.set: at most ${STORE_MAX_KEYS} keys.`);
      const total = Object.entries(next).reduce((s, [k, v]) => s + k.length + v.length, 0);
      if (total > STORE_MAX_TOTAL) throw new Error(`store.set: at most ${STORE_MAX_TOTAL / 1024} KB in all.`);
      writeAll(storage, n, next);
      return true;
    },
    'store.delete': async ({ key }) => {
      const n = name();
      const all = readAll(storage, n);
      if (!Object.prototype.hasOwnProperty.call(all, key)) return false;
      delete all[key];
      writeAll(storage, n, all);
      return true;
    },
    'store.keys': async () => Object.entries(readAll(storage, name())).map(([key, v]) => ({ key, size: String(v).length })),
  };
}
