// attest.js (creator platform, gap 6). Signed data from attesters a creator declares. Covex knows
// no attester: the creator declares an x-only key, the hash it signs (blake2b256 or sha256 of the
// message bytes, BIP340 Schnorr), and optionally a public https source with the JSON paths of its
// items, messages and signatures, a message prefix and a field separator. On chain a contract
// checks the same thing, for example
//   require(checkMsgSig(sig, blake2b(message), pubkey(key)));
import { schnorr } from '@noble/curves/secp256k1';
import { blake2b } from '@noble/hashes/blake2b';
import { sha256 } from '@noble/hashes/sha256';
import { hexToBytes, bytesToHex } from './codec.js';

const enc = new TextEncoder();
const HEX64 = /^[0-9a-f]{64}$/;
const HEX128 = /^[0-9a-f]{128}$/;
export const ATTEST_HASHES = ['blake2b256', 'sha256'];
const PATH = /^(?:[A-Za-z0-9_-]{1,40})(?:\.[A-Za-z0-9_-]{1,40}){0,7}$/;

const hashOf = (hash, bytes) => (hash === 'sha256' ? sha256(bytes) : blake2b(bytes, { dkLen: 32 }));
export const attestDigest = (message, hash = 'blake2b256') => hashOf(hash, enc.encode(String(message)));
export const attestDigestHex = (message, hash = 'blake2b256') => bytesToHex(attestDigest(message, hash));

/** True when signature (64 bytes hex) is by pubkey (x-only hex) over the declared hash of the message. */
export function attestOk(message, signature, pubkey, hash = 'blake2b256') {
  const sig = String(signature || '').toLowerCase();
  const pk = String(pubkey || '').toLowerCase();
  if (typeof message !== 'string' || !message || message.length > 1024 || !HEX128.test(sig) || !HEX64.test(pk) || !ATTEST_HASHES.includes(hash)) return false;
  try { return schnorr.verify(hexToBytes(sig), attestDigest(message, hash), hexToBytes(pk)); } catch { return false; }
}

/** The message as witness bytes, and, when the creator declared a separator, each part. */
export function messageBytes(message, separator = '') {
  const m = String(message);
  const out = { message_hex: bytesToHex(enc.encode(m)) };
  if (separator) out.parts_hex = m.split(separator).map((p) => bytesToHex(enc.encode(p)));
  return out;
}

const TAG = /^(?:[0-9a-f]{2}){0,32}$/;
const cat = (...parts) => { const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let o = 0; for (const p of parts) { out.set(p, o); o += p.length; } return out; };

/** A batch leaf with the creator's leaf tag (hex, default 00): H(tag || message bytes). */
export function merkleLeaf(message, hash = 'blake2b256', leafTag = '00') {
  return bytesToHex(hashOf(hash, cat(hexToBytes(leafTag), enc.encode(String(message)))));
}

/** Folds a leaf up a proof with the creator's node tag (hex, default 01): each step H(tag || left || right).
 * A step is { hash, side: left | right } or a 32 byte hex string whose side is bit n of index. Null when malformed. */
export function merkleFold(leafHex, proof, hash = 'blake2b256', nodeTag = '01', index = null) {
  if (!Array.isArray(proof) || proof.length > 32) return null;
  const tag = hexToBytes(nodeTag);
  let r = hexToBytes(leafHex);
  for (let n = 0; n < proof.length; n++) {
    const step = proof[n];
    let h; let left;
    if (typeof step === 'string') {
      if (!Number.isSafeInteger(index) || index < 0) return null;
      h = step; left = Math.floor(index / 2 ** n) % 2 === 1;
    } else if (step && typeof step === 'object') {
      const side = String(step.side ?? step.position ?? '').toLowerCase();
      if (!['left', 'l', 'right', 'r'].includes(side)) return null;
      h = step.hash; left = side[0] === 'l';
    } else return null;
    h = String(h || '').trim().toLowerCase();
    if (!HEX64.test(h)) return null;
    const o = hexToBytes(h);
    r = hashOf(hash, left ? cat(tag, o, r) : cat(tag, r, o));
  }
  return bytesToHex(r);
}

/** True when the message's leaf folds to root and the root carries a BIP340 signature by pubkey,
 * over the root itself (raw) or over the declared hash of the root bytes (hash). */
export function batchOk(message, b, attester) {
  const a = attester || {};
  const c = a.batch || {};
  const hash = a.hash || 'blake2b256';
  const root = String(b?.root || '').toLowerCase();
  const sig = String(b?.root_signature || '').toLowerCase();
  const pk = String(a.pubkey || '').toLowerCase();
  if (typeof message !== 'string' || !message || message.length > 1024 || !HEX64.test(root) || !HEX128.test(sig) || !HEX64.test(pk)) return false;
  const leaf = merkleLeaf(message, hash, c.leaf_tag ?? '00');
  if (merkleFold(leaf, b.proof, hash, c.node_tag ?? '01', b.index ?? null) !== root) return false;
  const digest = c.root_signed_as === 'hash' ? hashOf(hash, hexToBytes(root)) : hexToBytes(root);
  try { return schnorr.verify(hexToBytes(sig), digest, hexToBytes(pk)); } catch { return false; }
}

/** Checks an attesters list the way the server does. Returns a clean copy. */
export function normalizeAttesters(list) {
  if (!Array.isArray(list)) return [];
  if (list.length > 8) throw new Error('A project declares at most 8 attesters.');
  const seen = new Set();
  return list.map((a) => {
    const label = String(a?.label || '').trim();
    const pubkey = String(a?.pubkey || '').trim().toLowerCase();
    const source = String(a?.source_url || '').trim();
    const hash = String(a?.hash || 'blake2b256').trim();
    const items = String(a?.items_path || '').trim();
    const mfield = String(a?.message_field || 'message').trim();
    const sfield = String(a?.signature_field || 'signature').trim();
    const prefix = String(a?.prefix || '');
    const separator = String(a?.separator || '');
    const format = String(a?.format || '').trim().slice(0, 200);
    if (!/^[a-z0-9_-]{1,32}$/.test(label) || seen.has(label)) throw new Error('Each attester needs a unique label of 1 to 32 lowercase letters, digits, dash or underscore.');
    seen.add(label);
    if (!HEX64.test(pubkey)) throw new Error(`The key of attester ${label} is 32 bytes of hex.`);
    if (!ATTEST_HASHES.includes(hash)) throw new Error(`Attester ${label} signs blake2b256 or sha256 of the message.`);
    if (source) {
      let u;
      try { u = new URL(source); } catch { throw new Error(`The source of attester ${label} is not an address.`); }
      if (u.protocol !== 'https:' || u.username || u.password || (u.port && u.port !== '443') || !u.hostname.includes('.') || /^[\d.]+$/.test(u.hostname) || u.hostname.startsWith('[')) throw new Error(`The source of attester ${label} must be a public https address.`);
    }
    if ((items && !PATH.test(items)) || !PATH.test(mfield) || !PATH.test(sfield)) throw new Error(`The paths of attester ${label} are dotted names or indexes, such as data.items or round.signature.`);
    if (prefix.length > 120 || [...separator].length > 1) throw new Error(`Attester ${label}: the prefix is at most 120 characters and the separator one character.`);
    const out = { label, pubkey, hash, source_url: source, items_path: items, message_field: mfield, signature_field: sfield, prefix, separator, format };
    const proof = String(a?.batch?.proof_field ?? a?.proof_field ?? '').trim();
    if (proof) {
      const g = (k, d) => String(a?.batch?.[k] ?? a?.[k] ?? d).trim();
      const batch = { proof_field: proof, index_field: g('index_field', ''), root_field: g('root_field', 'root'), root_signature_field: g('root_signature_field', ''), leaf_tag: g('leaf_tag', '00').replace(/^0x/i, '').toLowerCase(), node_tag: g('node_tag', '01').replace(/^0x/i, '').toLowerCase(), root_signed_as: g('root_signed_as', 'raw') };
      const pathOk = (p) => !p || PATH.test(p);
      if (!PATH.test(proof) || !batch.root_field || !PATH.test(batch.root_field) || !pathOk(batch.index_field) || !pathOk(batch.root_signature_field) || !TAG.test(batch.leaf_tag) || !TAG.test(batch.node_tag) || !['raw', 'hash'].includes(batch.root_signed_as)) throw new Error(`Attester ${label}: a batch proof names its proof, root and optional index and root signature paths, leaf and node tags of up to 32 bytes of hex, and a root signed raw or hashed.`);
      out.batch = batch;
    }
    return out;
  });
}

/** Keeps only the items that check against the declared attester (the page checks again after the server):
 * by their own signature, or, when the attester declares a batch proof, by a leaf that folds to a signed root. */
export function checkedItems(items, attester) {
  const a = typeof attester === 'string' ? { pubkey: attester } : (attester || {});
  const hash = a.hash || 'blake2b256';
  const out = [];
  for (const i of Array.isArray(items) ? items : []) {
    const m = i?.message;
    if (!String(m || '').startsWith(a.prefix || '')) continue;
    const direct = attestOk(m, i?.signature, a.pubkey, hash);
    const batch = !direct && a.batch && i?.batch && batchOk(m, i.batch, a);
    if (!direct && !batch) continue;
    const item = { message: m, pubkey: a.pubkey, hash, digest: attestDigestHex(m, hash), ...messageBytes(m, a.separator || '') };
    if (direct) item.signature = i.signature.toLowerCase();
    if (batch) item.batch = { root: i.batch.root.toLowerCase(), root_signature: i.batch.root_signature.toLowerCase(), leaf: merkleLeaf(m, hash, a.batch.leaf_tag ?? '00'), proof: i.batch.proof, index: i.batch.index ?? null };
    out.push(item);
  }
  return out;
}
