// commitReveal.js - browser-side commit-reveal helpers for batch v5 games (chess seat,
// tic_match, connect4, checkers). Generates a random 32-byte secret, hashes it with
// blake2b-256 to get the on-chain commit, stores the secret in localStorage keyed by
// commit (and optionally txid), and mirrors the on-chain first-mover draw bit.
import { blake2b } from '@noble/hashes/blake2b';
import { bytesToHex, hexToBytes } from './redeemer/covenantRedeemer.js';
import { apiUrl } from './apiBase.js';

const STORAGE_KEY = 'covex.commit.secrets.v1';
const HEX32 = /^[0-9a-f]{64}$/;
export const ZERO32 = '00'.repeat(32);

export function randomHex32() {
  const bytes = new Uint8Array(32);
  if (globalThis.crypto?.getRandomValues) {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < 32; i += 1) bytes[i] = Math.floor(Math.random() * 256);
  }
  return bytesToHex(bytes);
}

export function commitOfSecret(secretHex) {
  const s = String(secretHex || '').trim().toLowerCase();
  if (!HEX32.test(s)) throw new Error('The secret must be 32 bytes of hex.');
  return bytesToHex(blake2b(hexToBytes(s), { dkLen: 32 }));
}

export function isValidSecretForCommit(secretHex, commitHex) {
  const s = String(secretHex || '').trim().toLowerCase();
  const c = String(commitHex || '').trim().toLowerCase();
  if (!HEX32.test(s) || !HEX32.test(c)) return false;
  return commitOfSecret(s) === c;
}

/** True when blake2b(secret || salt)[0] & 0x7f is odd -> joiner / white-for-joiner moves first. */
export function joinerIsFirst(secretHex, saltHex) {
  const s = String(secretHex || '').trim().toLowerCase();
  const sa = String(saltHex || '').trim().toLowerCase();
  if (!HEX32.test(s) || !HEX32.test(sa)) throw new Error('Both secret and salt must be 32 bytes of hex.');
  const buf = new Uint8Array(64);
  buf.set(hexToBytes(s), 0);
  buf.set(hexToBytes(sa), 32);
  const digest = blake2b(buf, { dkLen: 32 });
  return ((digest[0] & 0x7f) % 2) === 1;
}

export function newCommitPair() {
  const secretHex = randomHex32();
  const commitHex = commitOfSecret(secretHex);
  return { secretHex, commitHex };
}

function readAll(storage = globalThis.localStorage) {
  try {
    const raw = storage?.getItem(STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function saveCommitSecret({ commitHex, secretHex, kind = '', txId = '' }, storage = globalThis.localStorage) {
  const c = String(commitHex || '').trim().toLowerCase();
  const s = String(secretHex || '').trim().toLowerCase();
  if (!HEX32.test(c) || !HEX32.test(s)) return;
  try {
    const all = readAll(storage).filter((x) => x && x.commitHex !== c);
    all.push({ commitHex: c, secretHex: s, kind: String(kind || ''), txId: String(txId || '').toLowerCase(), at: Date.now() });
    storage?.setItem(STORAGE_KEY, JSON.stringify(all.slice(-200)));
  } catch { /* private mode */ }
}

export function tagCommitSecretTx(commitHex, txId, storage = globalThis.localStorage) {
  const c = String(commitHex || '').trim().toLowerCase();
  const t = String(txId || '').trim().toLowerCase();
  if (!HEX32.test(c) || !HEX32.test(t)) return;
  try {
    const all = readAll(storage).map((x) => (x && x.commitHex === c ? { ...x, txId: t } : x));
    storage?.setItem(STORAGE_KEY, JSON.stringify(all));
  } catch { /* private mode */ }
}

export function loadCommitSecret({ commitHex = '', txId = '' } = {}, storage = globalThis.localStorage) {
  const c = String(commitHex || '').trim().toLowerCase();
  const t = String(txId || '').trim().toLowerCase();
  const all = readAll(storage);
  if (HEX32.test(c)) {
    const hit = all.find((x) => x && x.commitHex === c && HEX32.test(x.secretHex));
    if (hit) return hit.secretHex;
  }
  if (HEX32.test(t)) {
    const hit = all.find((x) => x && x.txId === t && HEX32.test(x.secretHex));
    if (hit) return hit.secretHex;
  }
  return '';
}


async function wait(ms) {
  await new Promise((r) => setTimeout(r, ms));
}

/**
 * Persist a raffle creator secret on the server after genesis so the keeper can reveal
 * it when the window opens. The secret is never written to the console. The server
 * checks the hash, binds the request to the recorded genesis transaction, and refuses
 * a second different write.
 */
export async function holdRaffleSecret(
  { commitHex, secretHex, genesisTxId, post, sleep = wait, tries = 8, waitMs = 2000 } = {},
) {
  const commit_hex = String(commitHex || '').trim().toLowerCase();
  const secret_hex = String(secretHex || '').trim().toLowerCase();
  const genesis_tx_id = String(genesisTxId || '').trim().toLowerCase();
  if (!HEX32.test(commit_hex) || !HEX32.test(secret_hex) || !HEX32.test(genesis_tx_id)) {
    return { ok: false, error: 'missing' };
  }
  if (!isValidSecretForCommit(secret_hex, commit_hex)) {
    return { ok: false, error: 'mismatch' };
  }
  const send = post || (async (path, body) => {
    const r = await fetch(apiUrl(path), {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify(body),
    });
    const json = await r.json().catch(() => null);
    return { ok: r.ok, status: r.status, body: json };
  });
  let last = { ok: false, error: 'unavailable' };
  for (let i = 0; i < tries; i += 1) {
    try {
      const r = await send('/raffle/hold-secret', { commit_hex, secret_hex, genesis_tx_id });
      if (r?.ok && r.body?.success) return { ok: true, held: r.body.held || 'written' };
      last = { ok: false, status: r?.status, error: r?.body?.error || 'refused' };
      if (r?.status === 400 || r?.status === 409 || r?.status === 413) return last;
    } catch {
      last = { ok: false, error: 'unavailable' };
    }
    if (i + 1 < tries) await sleep(waitMs);
  }
  return last;
}

/** After a raffle genesis is on chain and tagged locally, hold the secret for the keeper. */
export async function afterRaffleGenesis({ kind, txid, commitHex, load = loadCommitSecret, hold = holdRaffleSecret } = {}) {
  if (kind !== 'raffle' || !txid || !commitHex) return { ok: false, skipped: true };
  const secretHex = load({ commitHex, txId: txid });
  if (!secretHex) return { ok: false, error: 'missing-local' };
  try {
    return await hold({ commitHex, secretHex, genesisTxId: txid });
  } catch {
    return { ok: false, error: 'unavailable' };
  }
}
