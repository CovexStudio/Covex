// chat/crypto.js (chat stream). End to end encryption between two chat keys and the chat key
// signatures. ECDH on secp256k1 between the two x-only chat keys (the shared x coordinate is the
// same for either y, so x-only keys are enough), HKDF-SHA256 bound to the event, room and both
// keys, then AES-256-GCM (WebCrypto) with a fresh 12 byte iv per message and the message header
// as additional data. The plaintext is the sent-at time, the text length and the text, padded to
// a multiple of 32 bytes so the length on chain says little about the message.
import { secp256k1, schnorr } from '@noble/curves/secp256k1';
import { hkdf } from '@noble/hashes/hkdf';
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, hexToBytes } from '../codec.js';
import { concat, sigDigest, MAX_TEXT_BYTES, cleanText } from './format.js';

const enc = new TextEncoder();
const dec = new TextDecoder('utf-8', { fatal: true });
const subtle = () => {
  const s = globalThis.crypto?.subtle;
  if (!s) throw new Error('This browser has no WebCrypto, so it cannot encrypt chat.');
  return s;
};

export function randomBytes(n) {
  const b = new Uint8Array(n);
  globalThis.crypto.getRandomValues(b);
  return b;
}

/** A new chat key: 32 byte secret and its x-only public key, both hex. */
export function newChatKey() {
  const priv = schnorr.utils.randomPrivateKey();
  return { priv: bytesToHex(priv), xonly: bytesToHex(schnorr.getPublicKey(priv)) };
}

export const xonlyOf = (privHex) => bytesToHex(schnorr.getPublicKey(hexToBytes(privHex)));

/** The shared secret's x coordinate between my secret and the peer's x-only key. */
export function sharedX(myPrivHex, peerXonlyHex) {
  const point = secp256k1.getSharedSecret(hexToBytes(myPrivHex), hexToBytes(`02${String(peerXonlyHex).toLowerCase()}`), true);
  return point.slice(1);
}

/** The AES key for one pair of chat keys in one room of one event. Symmetric in the two keys. */
export function pairKey(myPrivHex, peerXonlyHex, { event, room }) {
  const me = xonlyOf(myPrivHex);
  const peer = String(peerXonlyHex).toLowerCase();
  const [a, b] = me < peer ? [me, peer] : [peer, me];
  const info = concat(enc.encode('covex-chat-v1\n'), hexToBytes(String(event).toLowerCase()), enc.encode(`\n${room}\n`), hexToBytes(a), hexToBytes(b));
  return hkdf(sha256, sharedX(myPrivHex, peer), enc.encode('CovexChatV1 salt'), info, 32);
}

function pad(text) {
  const t = enc.encode(cleanText(text));
  if (t.length > MAX_TEXT_BYTES) throw new Error(`A message is at most ${MAX_TEXT_BYTES} bytes.`);
  const raw = 2 + t.length;
  const out = new Uint8Array(Math.max(32, Math.ceil(raw / 32) * 32));
  out[0] = (t.length >> 8) & 0xff; out[1] = t.length & 0xff;
  out.set(t, 2);
  return out;
}

function unpad(b) {
  if (b.length < 2) throw new Error('The message is too short.');
  const n = (b[0] << 8) | b[1];
  if (n < 1 || n > MAX_TEXT_BYTES || 2 + n > b.length) throw new Error('The message length is not valid.');
  for (let i = 2 + n; i < b.length; i += 1) if (b[i] !== 0) throw new Error('The message padding is not zero.');
  return dec.decode(b.subarray(2, 2 + n));
}

/** Additional data for the AEAD: every field of the header that is not secret. */
export function aadOf({ event, room, from, to, sentAt }) {
  return enc.encode(`CVXC/1/sealed\n${String(event).toLowerCase()}\n${room}\n${String(from).toLowerCase()}\n${String(to).toLowerCase()}\n${Math.floor(Number(sentAt))}`);
}

export async function seal(keyBytes, text, header) {
  const k = await subtle().importKey('raw', keyBytes, { name: 'AES-GCM' }, false, ['encrypt']);
  const iv = randomBytes(12);
  const ct = new Uint8Array(await subtle().encrypt({ name: 'AES-GCM', iv, additionalData: aadOf(header), tagLength: 128 }, k, pad(text)));
  return { iv: bytesToHex(iv), ciphertext: bytesToHex(ct) };
}

export async function open(keyBytes, { iv, ciphertext }, header) {
  const k = await subtle().importKey('raw', keyBytes, { name: 'AES-GCM' }, false, ['decrypt']);
  const pt = new Uint8Array(await subtle().decrypt({ name: 'AES-GCM', iv: hexToBytes(iv), additionalData: aadOf(header), tagLength: 128 }, k, hexToBytes(ciphertext)));
  return unpad(pt);
}

/** BIP340 signature by the chat key over the domain separated digest of the unsigned bytes. */
export function signUnsigned(privHex, unsigned) {
  return bytesToHex(schnorr.sign(sigDigest(unsigned), hexToBytes(privHex), randomBytes(32)));
}

export function verifyUnsigned(xonlyHex, unsigned, sigHex) {
  try { return schnorr.verify(hexToBytes(sigHex), sigDigest(unsigned), hexToBytes(xonlyHex)); } catch { return false; }
}
