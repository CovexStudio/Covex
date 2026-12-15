// secretCommit.js (grokbot3 CS-30 R3). A creator secret and its commit, for a constructor value such
// as a committed seed. Pure: the secret never leaves the browser through this module.
import { blake2b } from '@noble/hashes/blake2b';
import { sha256 } from '@noble/hashes/sha256';

const HEX = /^(?:[0-9a-f]{2})+$/i;
export const toHex = (b) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
export const fromHex = (h) => Uint8Array.from(String(h).match(/../g) || [], (x) => parseInt(x, 16));

/** n random bytes as hex. rng(bytes) fills the array (crypto.getRandomValues by default). */
export function makeSecret(n = 32, rng = (a) => globalThis.crypto.getRandomValues(a)) {
  if (!Number.isInteger(n) || n < 1 || n > 64) throw new Error('A secret is 1 to 64 bytes.');
  return toHex(rng(new Uint8Array(n)));
}

/** Bytes of a secret written as hex (0x optional) or as text. */
export function secretBytes(input, as = 'hex') {
  const s = String(input ?? '');
  if (as === 'text') { if (!s) throw new Error('Write the secret.'); return new TextEncoder().encode(s); }
  const h = s.trim().replace(/^0x/i, '');
  if (!HEX.test(h)) throw new Error('The secret is not hex. Pick text, or write pairs of 0-9 and a-f.');
  return fromHex(h);
}

/** The commit of a secret: blake2b with a 32 byte digest (what a covenant's blake2b gives) or sha256. */
export function commitOf(bytes, alg = 'blake2b') {
  if (alg === 'sha256') return toHex(sha256(bytes));
  if (alg === 'blake2b') return toHex(blake2b(bytes, { dkLen: 32 }));
  throw new Error('The hash is blake2b or sha256.');
}

const KEY = 'covex:creator-secrets';
/** Keeps the secret in this browser, keyed by its commit, so the creator can reveal it later. */
export function keepSecret({ secret, commit, alg, label = '' }, storage = globalThis.localStorage) {
  if (!storage) return false;
  let all = [];
  try { all = JSON.parse(storage.getItem(KEY) || '[]'); } catch { all = []; }
  if (!Array.isArray(all)) all = [];
  const row = { secret, commit, alg, label: String(label).slice(0, 60), at: Date.now() };
  try { storage.setItem(KEY, JSON.stringify([row, ...all.filter((r) => r.commit !== commit)].slice(0, 100))); return true; } catch { return false; }
}
export function keptSecrets(storage = globalThis.localStorage) {
  try { const a = JSON.parse(storage?.getItem(KEY) || '[]'); return Array.isArray(a) ? a : []; } catch { return []; }
}
