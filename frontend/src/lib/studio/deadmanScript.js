// deadmanScript.js
// The exact redeem script covenant_builder.rs redeem_deadman emits, plus the
// kaspa: P2SH address of that script. Pressing the switch spends the current
// coin to a NEW script of this same shape whose deadline is tip + window, which
// is what restarts the clock. Kept pure so the Studio terminal and the tests
// share one encoder.

import { blake2b } from '@noble/hashes/blake2b';

const CHARSET = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';

function pushData(bytes) {
  if (bytes.length === 0) return [0x00];
  if (bytes.length >= 76) throw new Error('deadman script data is too long');
  return [bytes.length, ...bytes];
}

function pushU64(n) {
  if (!Number.isSafeInteger(n) || n < 0) throw new Error('deadman lock must be a non-negative safe integer');
  const buf = new Uint8Array(8);
  let x = BigInt(n);
  for (let i = 0; i < 8; i++) {
    buf[i] = Number(x & 0xffn);
    x >>= 8n;
  }
  let end = 8;
  while (end > 0 && buf[end - 1] === 0) end -= 1;
  if (end === 0) return [0x00];
  return pushData(buf.slice(0, end));
}

function hexToBytes(hex) {
  const s = String(hex || '').trim().toLowerCase().replace(/^0x/, '');
  if (!/^[0-9a-f]{64}$/.test(s)) throw new Error('a deadman key must be 32 bytes of hex');
  const out = new Uint8Array(32);
  for (let i = 0; i < 32; i++) out[i] = parseInt(s.slice(i * 2, i * 2 + 2), 16);
  return out;
}

/** OP_IF owner CHECKSIG OP_ELSE lock CLTV heir CHECKSIG OP_ENDIF */
export function deadmanRedeemBytes(ownerHex, heirHex, lockDaa) {
  const owner = hexToBytes(ownerHex);
  const heir = hexToBytes(heirHex);
  return Uint8Array.from([
    0x63,
    ...pushData(owner),
    0xac,
    0x67,
    ...pushU64(lockDaa),
    0xb0,
    ...pushData(heir),
    0xac,
    0x68,
  ]);
}

export function deadmanRedeemHex(ownerHex, heirHex, lockDaa) {
  return [...deadmanRedeemBytes(ownerHex, heirHex, lockDaa)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function polymod(values) {
  let c = 1n;
  for (const d of values) {
    const c0 = c >> 35n;
    c = ((c & 0x07ffffffffn) << 5n) ^ BigInt(d);
    if (c0 & 1n) c ^= 0x98f2bc8e61n;
    if (c0 & 2n) c ^= 0x79b76d99e2n;
    if (c0 & 4n) c ^= 0xf33e5fb3c4n;
    if (c0 & 8n) c ^= 0xae2eabe2a8n;
    if (c0 & 16n) c ^= 0x1e4f43e470n;
  }
  return c ^ 1n;
}

function conv8to5(payload) {
  const padding = payload.length % 5 === 0 ? 0 : 1;
  const five = new Array(Math.floor((payload.length * 8) / 5) + padding).fill(0);
  let idx = 0;
  let buff = 0;
  let bits = 0;
  for (const byte of payload) {
    buff = (buff << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      five[idx] = (buff >> bits) & 31;
      buff &= (1 << bits) - 1;
      idx += 1;
    }
  }
  if (bits > 0) five[idx] = (buff << (5 - bits)) & 31;
  return five;
}

export function p2shAddressFromRedeem(redeemBytes, prefix = 'kaspa') {
  const hash = blake2b(redeemBytes, { dkLen: 32 });
  const five = conv8to5([8, ...hash]);
  const fivePrefix = [...prefix].map((ch) => ch.charCodeAt(0) & 31);
  const sum = polymod([...fivePrefix, 0, ...five, 0, 0, 0, 0, 0, 0, 0, 0]);
  const sumBytes = new Uint8Array(8);
  let x = sum;
  for (let i = 7; i >= 0; i--) {
    sumBytes[i] = Number(x & 0xffn);
    x >>= 8n;
  }
  const checksum = conv8to5(sumBytes.slice(3));
  const body = five.concat(checksum).map((c) => CHARSET[c]).join('');
  return `${prefix}:${body}`;
}

export const DAA_PER_DAY = 864000;

export function lockDaaFromDays(tipDaa, days) {
  if (!Number.isSafeInteger(tipDaa) || tipDaa <= 0) throw new Error('tip DAA is missing');
  if (!Number.isSafeInteger(days) || days < 1 || days > 365) throw new Error('the window is 1 to 365 days');
  return tipDaa + days * DAA_PER_DAY;
}
