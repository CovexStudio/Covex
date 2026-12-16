// session.js (creator platform, gap 2). Session keys: a key a creator's site may use to sign
// steps of that project's own covenant coins without opening the wallet each move (a move key).
// The key is made and kept in this browser only (IndexedDB of covex.studio, which the sandboxed
// site cannot read), one per project and label, and it signs only inputs that are coins of that
// project's compiled contracts. It never signs a wallet coin and holds no KAS of its own unless a
// covenant script says so. Generic: nothing here knows any game.
import { schnorr, secp256k1 } from '@noble/curves/secp256k1';
import { sha256 } from '@noble/hashes/sha256';
import { blake2b } from '@noble/hashes/blake2b';
import { bytesToHex, hexToBytes } from './codec.js';
import { signPsktWithKey } from '../../wallet/ext/signPskt.js';
import { messageOptions, messageDigest, signMessageWithKey } from '../../wallet/core/signMessage.js';

const DB = 'covex-session-keys';
const STORE = 'keys';
export const LABEL = /^[a-z0-9_-]{1,32}$/;

function openDb(idb = globalThis.indexedDB) {
  return new Promise((resolve, reject) => {
    if (!idb) { reject(new Error('This browser cannot keep a session key.')); return; }
    const r = idb.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE);
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error || new Error('The session key store did not open.'));
  });
}

async function tx(mode, fn, idb) {
  const db = await openDb(idb);
  return new Promise((resolve, reject) => {
    const t = db.transaction(STORE, mode);
    const s = t.objectStore(STORE);
    const out = fn(s);
    t.oncomplete = () => { db.close(); resolve(out.result); };
    t.onerror = () => { db.close(); reject(t.error); };
  });
}

export const keyId = (projectId, label) => `${projectId}:${label}`;

/** In memory store with the same calls, for tests and for browsers without IndexedDB. */
export function memoryStore() {
  const m = new Map();
  return { get: async (k) => m.get(k) || null, put: async (k, v) => { m.set(k, v); }, del: async (k) => { m.delete(k); }, all: async () => [...m.entries()] };
}

export function idbStore(idb) {
  return {
    get: (k) => tx('readonly', (s) => s.get(k), idb).then((v) => v || null),
    put: (k, v) => tx('readwrite', (s) => s.put(v, k), idb),
    del: (k) => tx('readwrite', (s) => s.delete(k), idb),
    all: async () => {
      const keys = await tx('readonly', (s) => s.getAllKeys(), idb);
      const vals = await tx('readonly', (s) => s.getAll(), idb);
      return keys.map((k, i) => [k, vals[i]]);
    },
  };
}

/** Returns the session key for a project label, making one when asked to. */
export async function sessionKey(store, projectId, label, { create = false } = {}) {
  if (!LABEL.test(String(label))) throw new Error('A session key label is 1 to 32 lowercase letters, digits, dash or underscore.');
  const id = keyId(projectId, label);
  const have = await store.get(id);
  if (have) return { xonly: have.xonly, created: have.created, fresh: false };
  if (!create) return null;
  const priv = schnorr.utils.randomPrivateKey();
  const xonly = bytesToHex(schnorr.getPublicKey(priv));
  await store.put(id, { priv: bytesToHex(priv), xonly, project: projectId, label, created: Date.now() });
  return { xonly, created: Date.now(), fresh: true };
}

export async function forgetKey(store, projectId, label) {
  await store.del(keyId(projectId, label));
}

/** Every session key of one project: Map xonly -> { label }. */
export async function projectKeys(store, projectId) {
  const out = new Map();
  for (const [k, v] of await store.all()) if (String(k).startsWith(`${projectId}:`) && v.xonly) out.set(v.xonly, { label: v.label });
  return out;
}

/** True when a redeem is a coin of one of the project's compiled contracts. */
export function isProjectCoin(project, redeemHex) {
  const r = String(redeemHex || '').toLowerCase();
  for (const c of Object.values(project?.compiled || {})) {
    const pre = String(c.code_prefix_hex || '');
    const suf = String(c.code_suffix_hex || '');
    if (!pre && !suf) continue;
    if (r.length === pre.length + suf.length + 2 * Number(c.state_len || 0) && r.startsWith(pre) && r.endsWith(suf)) return true;
  }
  return false;
}

/**
 * Session signatures for a wallet request: for each session key named in the plan's slots,
 * sign the inputs that carry its slots. Refuses any input that is not a coin of the project.
 * Returns { [xonly]: Map(index -> signatureHex) }.
 */
export async function sessionSignatures(store, project, plan, request) {
  const wanted = new Map();
  plan.inputs.forEach((inp, i) => {
    for (const s of inp.sig_slots) {
      if (s.by !== 'session') continue;
      if (!isProjectCoin(project, inp.redeem_hex)) throw new Error(`Input ${i + 1} is not a coin of this project, so its session key will not sign it.`);
      if (!wanted.has(s.signer)) wanted.set(s.signer, new Map());
      const t = s.sighash || 1;
      const had = wanted.get(s.signer).get(i);
      if (had !== undefined && had !== t) throw new Error(`Input ${i + 1} asks one session key for two kinds of signature.`);
      wanted.get(s.signer).set(i, t);
    }
  });
  const out = {};
  if (!wanted.size) return out;
  const all = await store.all();
  for (const [xonly, idx] of wanted) {
    const row = all.find(([k, v]) => String(k).startsWith(`${project.id}:`) && v.xonly && v.xonly === xonly)?.[1];
    if (!row) throw new Error('This device does not hold that session key.');
    const priv = hexToBytes(row.priv);
    try {
      const signed = signPsktWithKey({ txJsonString: request.txJsonString, options: { signInputs: [...idx].map(([index, sighashType]) => ({ index, sighashType })) }, privateKey: priv });
      out[xonly] = new Map(signed.signatures.map((s) => [s.index, s.signatureHex.toLowerCase()]));
    } finally {
      priv.fill(0);
    }
  }
  return out;
}

// ---- Commit and reveal (gap 5) ------------------------------------------------------------
// A 32 byte secret made in this browser, kept with the project's keys. The site gets only the
// commitments until it asks for the reveal, so fair draws need no server secret: each side
// commits, then reveals, and the covenant checks the hashes and mixes the secrets.

const secretId = (projectId, label) => `${projectId}:secret:${label}`;

export function commitments(secretHex) {
  const b = hexToBytes(secretHex);
  return { sha256: bytesToHex(sha256(b)), blake2b: bytesToHex(blake2b(b, { dkLen: 32 })) };
}

export async function sessionSecret(store, projectId, label, { create = false } = {}) {
  if (!LABEL.test(String(label))) throw new Error('A secret label is 1 to 32 lowercase letters, digits, dash or underscore.');
  const id = secretId(projectId, label);
  let row = await store.get(id);
  if (!row && create) {
    const s = new Uint8Array(32);
    globalThis.crypto.getRandomValues(s);
    row = { secret: bytesToHex(s), label, project: projectId, kind: 'secret', created: Date.now() };
    await store.put(id, row);
  }
  return row ? { label, ...commitments(row.secret) } : null;
}

export async function revealSecret(store, projectId, label) {
  const row = await store.get(secretId(projectId, label));
  if (!row) throw new Error('This device does not hold that secret.');
  return { label, secret: row.secret, ...commitments(row.secret) };
}

// ---- Messages signed with a session key (G10) ------------------------------------------------
// A message signature from a move key, for covenants that check one with checkMsgSig. It moves
// nothing: the message is hashed here (never a raw digest, and never anything that starts like a
// transaction hash), so it cannot stand in for a transaction signature.

/** Both forms of a session key's public key: x-only (Schnorr) and compressed (ECDSA). */
export async function sessionPublicKeys(store, projectId, label) {
  if (!LABEL.test(String(label))) throw new Error('A session key label is 1 to 32 lowercase letters, digits, dash or underscore.');
  const row = await store.get(keyId(projectId, label));
  if (!row) throw new Error('This device has no session key with that name. Ask for it with Covex.session.key first.');
  const priv = hexToBytes(row.priv);
  try {
    return { xonly: row.xonly, compressed: bytesToHex(secp256k1.getPublicKey(priv, true)), label };
  } finally { priv.fill(0); }
}

export async function sessionMessageSign(store, projectId, label, message, rawOpts) {
  const opts = messageOptions(rawOpts);
  const keys = await sessionPublicKeys(store, projectId, label);
  const row = await store.get(keyId(projectId, label));
  const priv = hexToBytes(row.priv);
  try {
    const signature = signMessageWithKey(message, priv, opts);
    return { signature, xonly: keys.xonly, public_key: opts.scheme === 'ecdsa' ? keys.compressed : keys.xonly, digest: bytesToHex(messageDigest(message, opts)), ...opts };
  } finally { priv.fill(0); }
}
