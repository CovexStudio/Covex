// chat/keys.js (chat stream). Chat keys live in their own IndexedDB on the Covex page
// (covex-chat-keys), one per event, room and seat. They are never in the session key store, so
// the session signer can never use one on a covenant coin, and the event's sandboxed site never
// sees a chat secret: it only asks the Covex page to send or read.
import { newChatKey } from './crypto.js';

const DB = 'covex-chat-keys';
const STORE = 'keys';
const MAX_MUTED = 500;
const validPlayer = player => typeof player === 'string' && /^[a-f0-9]{64}$/.test(player);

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
  try {
    return await new Promise((resolve, reject) => {
      const t = db.transaction(STORE, mode);
      t.onerror = t.onabort = () => reject(t.error || new Error('Chat storage was interrupted.'));
      const out = fn(t.objectStore(STORE), reject);
      t.oncomplete = () => resolve(out.result);
    });
  } finally { db.close(); }
}

export function chatIdbStore(idb) {
  const read = key => run('readonly', s => s.get(key), idb);
  return {
    get: async k => (await read(k)) ?? null,
    readMutes: async key => muteSet(await read(key)),
    put: (k, v) => run('readwrite', (s) => s.put(v, k), idb),
    del: (k) => run('readwrite', (s) => s.delete(k), idb),
    keys: () => run('readonly', (s) => s.getAllKeys(), idb),
    // Keep the whole edit inside a single transaction, including across tabs.
    updateMutes: (key, edit) => run('readwrite', (s, reject) => {
      const request = s.get(key);
      const out = {};
      request.onsuccess = () => {
        try {
          const { players, changed } = edit(request.result);
          if (changed) s.put(players, key);
          out.result = players;
        } catch (error) { reject(error); }
      };
      return out;
    }, idb),
  };
}

export function chatMemoryStore() {
  const m = new Map();
  return {
    get: async (k) => m.get(k) ?? null,
    readMutes: async key => muteSet(m.get(key)),
    put: async (k, v) => { m.set(k, v); },
    del: async (k) => { m.delete(k); },
    keys: async () => [...m.keys()],
    updateMutes: async (key, edit) => {
      const { players, changed } = edit(m.get(key));
      if (changed) m.set(key, [...players]);
      return players;
    },
  };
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

function muteSet(value) {
  const muted = new Set();
  if (value === undefined) return muted;
  if (!Array.isArray(value)) throw new Error('Could not read the saved mute list.');
  for (const player of value) {
    if (!validPlayer(player)) throw new Error('Could not read the saved mute list.');
    muted.add(player);
  }
  return muted;
}

export async function mutedPlayers(store, projectId) {
  const key = muteId(projectId);
  if (store.readMutes) return store.readMutes(key);
  return muteSet((await store.get(key)) ?? undefined);
}

export async function setMuted(store, projectId, player, on) {
  if (!validPlayer(player)) throw new Error('Name the player by their wallet key.');
  const key = muteId(projectId);
  const edit = value => {
    const muted = muteSet(value);
    const changed = muted.has(player) !== Boolean(on);
    if (changed && on && muted.size >= MAX_MUTED) {
      throw new Error(`The mute list holds up to ${MAX_MUTED} players. Unmute someone before adding another player.`);
    }
    if (on) muted.add(player); else muted.delete(player);
    return { players: [...muted], changed };
  };
  if (store.updateMutes) return store.updateMutes(key, edit);
  // Adapters with only get/put must confirm what was actually retained.
  const { players, changed } = edit((await store.get(key)) ?? undefined);
  if (changed) {
    await store.put(key, [...players]);
    const saved = await store.get(key);
    if (!Array.isArray(saved) || saved.length !== players.length || players.some((id, i) => saved[i] !== id)) {
      throw new Error('Could not verify the saved mute list.');
    }
  }
  return players;
}
