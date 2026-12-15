// chat/format.js (chat stream, owner t302u t303u). The CVXC v1 chat payload: one small Kaspa
// transaction per message, its payload tagged with the event and the room (a game, a table or
// any name the site picks). Generic: nothing here knows any game. Documented in docs/chat.md.
//
//   off  size  field
//   0    4     magic "CVXC"
//   4    1     version, 1
//   5    1     kind: 1 bind (links a chat key to a player), 2 sealed (end to end encrypted), 3 open
//   6    32    event id (the Covex project id)
//   38   1     room length R, 1 to 64
//   39   R     room, UTF-8
//   +    32    from: the sender's chat key, x-only
//   +    6     sent at: milliseconds since 1970 UTC, unsigned big endian
//   +    ...   body
//          bind:   seat length S (1 byte, 1 to 32) | seat UTF-8 | player key x-only (32) | player signature (64)
//          sealed: to chat key x-only (32) | iv (12) | length L (2) | AES-256-GCM ciphertext and tag (L)
//          open:   length L (2) | text UTF-8 (L)
//   +    64    BIP340 Schnorr signature by `from` over blake2b-256(key "CovexChatV1", every byte before it)
import { blake2b } from '@noble/hashes/blake2b';
import { bytesToHex, hexToBytes } from '../codec.js';

export const MAGIC_HEX = '43565843';
export const VERSION = 1;
export const KIND = Object.freeze({ bind: 1, sealed: 2, open: 3 });
export const KIND_NAME = Object.freeze({ 1: 'bind', 2: 'sealed', 3: 'open' });
export const MAX_TEXT_BYTES = 500;
export const MAX_ROOM_BYTES = 64;
export const MAX_SEAT_BYTES = 32;
export const MAX_CIPHER_BYTES = 528; // 32 * ceil((2 + 500) / 32) + 16
export const MAX_PAYLOAD_BYTES = 1024;
export const SIG_DOMAIN = 'CovexChatV1';

const HEX32 = /^[0-9a-f]{64}$/;
const enc = new TextEncoder();
const dec = new TextDecoder('utf-8', { fatal: true });

export function concat(...parts) {
  const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

const key32 = (v, what) => {
  const h = String(v ?? '').toLowerCase();
  if (!HEX32.test(h)) throw new Error(`${what} is 64 hex characters.`);
  return hexToBytes(h);
};

/** A room or seat: 1 to max bytes of UTF-8 with no control characters. */
export function cleanName(v, max, what) {
  const s = String(v ?? '');
  const b = enc.encode(s);
  if (!b.length || b.length > max) throw new Error(`${what} is 1 to ${max} bytes.`);
  if (/[\u0000-\u001f\u007f]/.test(s)) throw new Error(`${what} has a control character.`);
  return b;
}

/**
 * Plain text only. Control characters other than new line and tab are refused, runs of blank
 * lines are folded, and the text is at most MAX_TEXT_BYTES of UTF-8. Nothing here is ever HTML.
 */
export function cleanText(v) {
  let s = String(v ?? '').replace(/\r\n?/g, '\n').replace(/[\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, '');
  if (/[\u0000-\u0008\u000b-\u001f\u007f]/.test(s)) throw new Error('A message is plain text with no control characters.');
  s = s.replace(/\n{3,}/g, '\n\n').trim();
  const b = enc.encode(s);
  if (!b.length) throw new Error('The message is empty.');
  if (b.length > MAX_TEXT_BYTES) throw new Error(`A message is at most ${MAX_TEXT_BYTES} bytes.`);
  return s;
}

function u48(ms) {
  const n = Math.floor(Number(ms));
  if (!Number.isFinite(n) || n < 0 || n > 0xffffffffffff) throw new Error('sent at is milliseconds since 1970.');
  const out = new Uint8Array(6);
  let v = n;
  for (let i = 5; i >= 0; i -= 1) { out[i] = v % 256; v = Math.floor(v / 256); }
  return out;
}
const u16 = (n) => new Uint8Array([(n >> 8) & 0xff, n & 0xff]);

/** The digest the sender's chat key signs: blake2b-256 keyed with SIG_DOMAIN over the unsigned bytes. */
export function sigDigest(unsigned) {
  return blake2b(unsigned, { dkLen: 32, key: enc.encode(SIG_DOMAIN) });
}

/** The unsigned bytes of a message (everything before the trailing signature). */
export function encodeUnsigned(m) {
  const kind = KIND[m.kind];
  if (!kind) throw new Error('kind is bind, sealed or open.');
  const room = cleanName(m.room, MAX_ROOM_BYTES, 'A room');
  const head = concat(hexToBytes(MAGIC_HEX), new Uint8Array([VERSION, kind]), key32(m.event, 'The event id'), new Uint8Array([room.length]), room, key32(m.from, 'The chat key'), u48(m.sentAt));
  let body;
  if (m.kind === 'bind') {
    const seat = cleanName(m.seat, MAX_SEAT_BYTES, 'A seat');
    const sig = hexToBytes(String(m.playerSig || '').toLowerCase());
    if (sig.length !== 64) throw new Error('The player signature is 64 bytes.');
    body = concat(new Uint8Array([seat.length]), seat, key32(m.player, 'The player key'), sig);
  } else if (m.kind === 'sealed') {
    const iv = hexToBytes(String(m.iv || '').toLowerCase());
    const ct = hexToBytes(String(m.ciphertext || '').toLowerCase());
    if (iv.length !== 12) throw new Error('The iv is 12 bytes.');
    if (ct.length < 17 || ct.length > MAX_CIPHER_BYTES) throw new Error('The ciphertext length is not valid.');
    body = concat(key32(m.to, 'The receiving chat key'), iv, u16(ct.length), ct);
  } else {
    const t = enc.encode(cleanText(m.text));
    body = concat(u16(t.length), t);
  }
  const out = concat(head, body);
  if (out.length + 64 > MAX_PAYLOAD_BYTES) throw new Error('The chat payload is too large.');
  return out;
}

/** The full payload: unsigned bytes plus the 64 byte signature. */
export function encodePayload(m, sigHex) {
  const s = hexToBytes(String(sigHex || '').toLowerCase());
  if (s.length !== 64) throw new Error('The chat key signature is 64 bytes.');
  return concat(encodeUnsigned(m), s);
}

/** Cheap check before a full decode. */
export function looksLikeChat(hex) {
  const h = String(hex || '').toLowerCase();
  return h.startsWith(`${MAGIC_HEX}01`) && /^(?:[0-9a-f]{2})+$/.test(h) && h.length <= MAX_PAYLOAD_BYTES * 2;
}

/** Decode a payload. Throws on anything that is not a well formed CVXC v1 message. */
export function decodePayload(input) {
  const b = typeof input === 'string' ? hexToBytes(String(input).toLowerCase()) : input;
  if (!(b instanceof Uint8Array)) throw new Error('A chat payload is bytes.');
  if (b.length > MAX_PAYLOAD_BYTES) throw new Error('The chat payload is too large.');
  let o = 0;
  const need = (n) => { if (o + n > b.length) throw new Error('The chat payload ended early.'); const s = b.subarray(o, o + n); o += n; return s; };
  if (bytesToHex(need(4)) !== MAGIC_HEX) throw new Error('This is not a Covex chat payload.');
  const [ver, kindByte] = need(2);
  if (ver !== VERSION) throw new Error(`Chat version ${ver} is not supported.`);
  const kind = KIND_NAME[kindByte];
  if (!kind) throw new Error('Unknown chat message kind.');
  const event = bytesToHex(need(32));
  const rl = need(1)[0];
  if (rl < 1 || rl > MAX_ROOM_BYTES) throw new Error('The room length is not valid.');
  const room = dec.decode(need(rl));
  const from = bytesToHex(need(32));
  let sentAt = 0;
  for (const x of need(6)) sentAt = sentAt * 256 + x;
  const m = { version: VERSION, kind, event, room, from, sentAt };
  if (kind === 'bind') {
    const sl = need(1)[0];
    if (sl < 1 || sl > MAX_SEAT_BYTES) throw new Error('The seat length is not valid.');
    m.seat = dec.decode(need(sl));
    m.player = bytesToHex(need(32));
    m.playerSig = bytesToHex(need(64));
  } else if (kind === 'sealed') {
    m.to = bytesToHex(need(32));
    m.iv = bytesToHex(need(12));
    const l = (need(1)[0] << 8) | need(1)[0];
    if (l < 17 || l > MAX_CIPHER_BYTES) throw new Error('The ciphertext length is not valid.');
    m.ciphertext = bytesToHex(need(l));
  } else {
    const l = (need(1)[0] << 8) | need(1)[0];
    if (l < 1 || l > MAX_TEXT_BYTES) throw new Error('The text length is not valid.');
    m.text = dec.decode(need(l));
  }
  const unsigned = b.slice(0, o);
  m.sig = bytesToHex(need(64));
  if (o !== b.length) throw new Error('The chat payload has bytes after the signature.');
  m.unsigned = unsigned;
  return m;
}

/** The text a player signs with Covex Wallet (Kaspa personal message) to link a chat key to a seat. */
export function bindingText({ event, room, seat, chat }) {
  key32(event, 'The event id'); key32(chat, 'The chat key');
  cleanName(room, MAX_ROOM_BYTES, 'A room'); cleanName(seat, MAX_SEAT_BYTES, 'A seat');
  return [
    'Covex chat key',
    `Event: ${String(event).toLowerCase()}`,
    `Room: ${room}`,
    `Seat: ${seat}`,
    `Chat key: ${String(chat).toLowerCase()}`,
    'This key only sends chat messages for this event. It cannot spend your wallet or the event covenant.',
  ].join('\n');
}

export { bytesToHex, hexToBytes };
