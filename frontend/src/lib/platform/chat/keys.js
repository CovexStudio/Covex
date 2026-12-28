// chat/keys.js (chat stream). Chat keys live in their own IndexedDB on the Covex page
// (covex-chat-keys), one per event, room and seat. They are never in the session key store, so
// the session signer can never use one on a covenant coin, and the event's sandboxed site never
// sees a chat secret: it only asks the Covex page to send or read.
import { newChatKey } from './crypto.js';

const DB = 'covex-chat-keys';
const STORE = 'keys';

function openDb(idb = globalThis.indexedDB) {
  return new Promise((resolve, reject) => {
    if (!idb) { reject(new Error('This browser cannot keep a chat key.')); return; }
    const r = idb.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE);
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error || new Error('The chat key store did not open.'));
  });
}

async function run(mode, fn, idb) {
  const db = await openDb(idb);
  return new Promise((resolve, reject) => {
    const t = db.transaction(STORE, mode);
    const out = fn(t.objectStore(STORE));
    t.oncomplete = () => { db.close(); resolve(out.result); };
    t.onerror = () => { db.close(); reject(t.error); };
  });
}

export function chatIdbStore(idb) {
  return {
    get: (k) => run('readonly', (s) => s.get(k), idb).then((v) => v || null),
    put: (k, v) => run('readwrite', (s) => s.put(v, k), idb),
    del: (k) => run('readwrite', (s) => s.delete(k), idb),
    keys: () => run('readonly', (s) => s.getAllKeys(), idb),
  };
}

export function chatMemoryStore() {
  const m = new Map();
  return { get: async (k) => m.get(k) || null, put: async (k, v) => { m.set(k, v); }, del: async (k) => { m.delete(k); }, keys: async () => [...m.keys()] };
}

export const keyId = (projectId, room, seat) => `${projectId}|k|${room}|${seat}`;
const muteId = (projectId) => `${projectId}|mute`;

export async function getKey(store, projectId, room, seat) {
  return store.get(keyId(projectId, room, seat));
}

export async function makeKey(store, projectId, room, seat) {
  const have = await getKey(store, projectId, room, seat);
  if (have) return have;
  const k = newChatKey();
  const row = { priv: k.priv, xonly: k.xonly, project: projectId, room, seat, player: '', playerSig: '', bindPayload: '', created: Date.now(), coins: [], coinsAt: 0 };
  await store.put(keyId(projectId, room, seat), row);
  return row;
}

export async function saveKey(store, row) {
  await store.put(keyId(row.project, row.room, row.seat), row);
  return row;
}

export async function forgetKey(store, projectId, room, seat) {
  await store.del(keyId(projectId, room, seat));
}

/** Only this account’s linked chat keys for the current room: Map xonly -> secret. */
export async function eventSecrets(store, projectId, room, viewer) {
  const out = new Map();
  if (!viewer) return out;
  for (const k of await store.keys()) {
    if (!String(k).startsWith(`${projectId}|k|${room}|`)) continue;
    const row = await store.get(k);
    if (row?.project===projectId && row?.room===room && row?.player===viewer && row.xonly && row.priv) out.set(row.xonly, row.priv);
  }
  return out;
}

export async function mutedPlayers(store, projectId) {
  const v = await store.get(muteId(projectId));
  return new Set(Array.isArray(v) ? v : []);
}

export async function setMuted(store, projectId, player, on) {
  const s = await mutedPlayers(store, projectId);
  if (on) s.add(player); else s.delete(player);
  await store.put(muteId(projectId), [...s].slice(-500));
  return [...s];
}
