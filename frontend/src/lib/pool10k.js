// The 1,000 ticket draw. One ticket is 10 KAS. The named ticket is paid 9,800 KAS.
// A short draw returns the newest purchase first. The creator share is separate from those amounts.

import { blake2b } from '@noble/hashes/blake2b';
import { bytesToHex, hexToBytes, pushData } from './redeemer/covenantRedeemer.js';
import { encodeKaspaAddress, ADDRESS_VERSION } from './multiparty/kaspaAddress.js';
import { CODE_HEX } from './pool10kCode.js';

export const TICKETS = 1000n;
export const TICKET_SOMPI = 1000000000n;
export const PRIZE_PER_TICKET = 980000000n;
export const FEE_PER_TICKET = 20000000n;
export const SEED_SOMPI = 200000000n;
export const REFUND_AFTER = 580000000n;
export const CREATOR_HEX = 'a6d6092ddefaa01458cbd3017333c740197db0a5de534d03bda4f0758550d628';
export const COMMITMENT_HEX = '498db33483a45f21ac4758363dedd336295274ca58827a6a61c0239360854be0';

const DEPTH = 10;
const LEAVES = 1 << DEPTH;
const CODE = hexToBytes(CODE_HEX);

const blake = (bytes) => blake2b(bytes, { dkLen: 32 });
const concat = (...parts) => {
  let len = 0;
  for (const part of parts) len += part.length;
  const out = new Uint8Array(len);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
};
const u64 = (value) => {
  const out = new Uint8Array(8);
  new DataView(out.buffer).setBigUint64(0, BigInt(value), true);
  return out;
};
const readU64 = (bytes, offset) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getBigUint64(offset, true);

export const EMPTY_LEAF = blake(new Uint8Array(48));

function parent(left, right) {
  return blake(concat(left, right));
}

function leafBytes(entry) {
  return concat(entry.owner, u64(entry.start), u64(entry.count));
}

function leafHash(entry) {
  return blake(leafBytes(entry));
}

export function merkleRoot(entries) {
  let level = [];
  for (let i = 0; i < LEAVES; i += 1) {
    level.push(entries[i] ? leafHash(entries[i]) : EMPTY_LEAF);
  }
  while (level.length > 1) {
    const next = [];
    for (let i = 0; i < level.length; i += 2) next.push(parent(level[i], level[i + 1]));
    level = next;
  }
  return level[0];
}

function siblings(entries, index) {
  let level = [];
  for (let i = 0; i < LEAVES; i += 1) {
    level.push(entries[i] ? leafHash(entries[i]) : EMPTY_LEAF);
  }
  const out = [];
  let cursor = index;
  for (let depth = 0; depth < DEPTH; depth += 1) {
    out.push(level[cursor ^ 1]);
    cursor = Math.floor(cursor / 2);
    if (level.length === 1) break;
    const next = [];
    for (let i = 0; i < level.length; i += 2) next.push(parent(level[i], level[i + 1]));
    level = next;
  }
  return out;
}

function bits(index) {
  const out = [];
  for (let depth = 0; depth < DEPTH; depth += 1) out.push((index >> depth) & 1);
  return out;
}

export function encodeState(pool) {
  const out = new Uint8Array(144);
  const view = new DataView(out.buffer);
  view.setBigUint64(0, BigInt(pool.tickets), true);
  view.setBigUint64(8, BigInt(pool.prize), true);
  view.setBigUint64(16, BigInt(pool.fee), true);
  view.setBigUint64(24, BigInt(pool.entries.length), true);
  out.set(merkleRoot(pool.entries), 32);
  out.set(pool.creator, 64);
  out.set(pool.commitment, 96);
  view.setBigUint64(128, BigInt(pool.refundAfter), true);
  view.setBigUint64(136, BigInt(pool.seed), true);
  return out;
}

export function openPool() {
  return {
    tickets: 0n,
    prize: 0n,
    fee: 0n,
    entries: [],
    creator: hexToBytes(CREATOR_HEX),
    commitment: hexToBytes(COMMITMENT_HEX),
    refundAfter: REFUND_AFTER,
    seed: SEED_SOMPI,
  };
}

export function redeemBytes(pool) {
  const state = payloadFor(pool);
  return concat(pushData(state), pushData(CODE), CODE);
}

export function p2shScriptHex(pool) {
  const hash = blake(redeemBytes(pool));
  return `aa20${bytesToHex(hash)}87`;
}

export function poolAddress(pool) {
  return encodeKaspaAddress(blake(redeemBytes(pool)), { version: ADDRESS_VERSION.SCRIPT_HASH });
}

// The x-only key baked into the draw, not the script-hash address that holds the coins.
export function drawCreatorAddress() {
  return encodeKaspaAddress(hexToBytes(CREATOR_HEX), { version: ADDRESS_VERSION.PUBKEY });
}

export function buyPool(pool, owner, count) {
  if (pool.roster === false) {
    throw new Error('The purchase list is committed in the draw state. This page does not list those keys.');
  }
  const nextCount = BigInt(count);
  if (nextCount < 1n) throw new Error('A payment has to buy at least one ticket.');
  if (pool.tickets + nextCount > TICKETS) throw new Error('That many tickets would pass 1,000.');
  const start = pool.tickets;
  return {
    ...pool,
    tickets: pool.tickets + nextCount,
    prize: pool.prize + nextCount * PRIZE_PER_TICKET,
    fee: pool.fee + nextCount * FEE_PER_TICKET,
    entries: [...pool.entries, { owner, start, count: nextCount }],
    creator: pool.creator,
    commitment: pool.commitment,
  };
}

function encodeScriptNum(value) {
  let n = BigInt(value);
  if (n === 0n) return new Uint8Array(0);
  const negative = n < 0n;
  if (negative) n = -n;
  const bytes = [];
  let saturated = false;
  while (true) {
    if (n === 0n) {
      if (saturated) bytes.push(0);
      break;
    }
    const byte = Number(n & 0xffn);
    saturated = (byte & 0x80) !== 0;
    n >>= 8n;
    bytes.push(byte);
  }
  if (negative) bytes[bytes.length - 1] |= 0x80;
  return Uint8Array.from(bytes);
}

function pushPairs(items, index, sibs) {
  const flags = bits(index);
  for (let depth = DEPTH - 1; depth >= 0; depth -= 1) {
    items.push(sibs[depth]);
    items.push(encodeScriptNum(flags[depth]));
  }
}

/** Witness stack items, bottom to top, for a buy of `count` tickets. */
export function buyWitness(pool, owner, count) {
  const index = pool.entries.length;
  const next = buyPool(pool, owner, count);
  const items = [encodeScriptNum(count)];
  pushPairs(items, index, siblings(next.entries, index));
  pushPairs(items, index, siblings(pool.entries, index));
  items.push(owner);
  items.push(encodeScriptNum(count));
  const flags = bits(index);
  for (let depth = DEPTH - 1; depth >= 0; depth -= 1) items.push(encodeScriptNum(flags[depth]));
  items.push(encodeScriptNum(1));
  return items;
}

export function signatureScript(pool, witness) {
  const items = witness.map((item) => pushData(item));
  items.push(pushData(redeemBytes(pool)));
  return concat(...items);
}

export function buySignatureScript(pool, owner, count) {
  return signatureScript(pool, buyWitness(pool, owner, count));
}

export function p2pkScriptHex(owner) {
  const hex = owner instanceof Uint8Array ? bytesToHex(owner) : String(owner || '');
  if (!/^[0-9a-f]{64}$/i.test(hex)) throw new Error('A ticket key is not a public key.');
  return `20${hex.toLowerCase()}ac`;
}

export function poolValue(pool) {
  return pool.seed + pool.prize + pool.fee;
}

export function claimPool(pool) {
  if (pool.fee <= 0n) throw new Error('There is no creator share to take.');
  if (pool.roster === false) {
    if (!(pool.stateBytes instanceof Uint8Array) || pool.stateBytes.length !== 144) {
      throw new Error('The purchase list is committed in the draw state. This page does not list those keys.');
    }
    const stateBytes = new Uint8Array(pool.stateBytes);
    new DataView(stateBytes.buffer).setBigUint64(16, 0n, true);
    return { ...pool, fee: 0n, stateBytes };
  }
  return { ...pool, fee: 0n };
}

export function unwindPool(pool) {
  if (pool.entries.length === 0) throw new Error('There is no purchase to return.');
  const last = pool.entries[pool.entries.length - 1];
  return {
    ...pool,
    tickets: pool.tickets - last.count,
    prize: pool.prize - last.count * PRIZE_PER_TICKET,
    entries: pool.entries.slice(0, -1),
  };
}

export function commitmentMatches(secret) {
  return bytesToHex(blake(secret)) === COMMITMENT_HEX;
}

export function drawIndex(secret) {
  const digest = blake(secret);
  const view = new DataView(digest.buffer, digest.byteOffset, digest.byteLength);
  const wide = view.getBigUint64(0, true) & ((1n << 63n) - 1n);
  return wide % TICKETS;
}

export function ticketAt(pool, index) {
  return pool.entries.find((entry) => index >= entry.start && index < entry.start + entry.count) || null;
}

export function claimWitness() {
  return [encodeScriptNum(2)];
}

export function drawWitness(pool, secret) {
  const index = drawIndex(secret);
  const at = pool.entries.findIndex((entry) => index >= entry.start && index < entry.start + entry.count);
  if (at < 0) throw new Error('No ticket holds the number this secret names.');
  const entry = pool.entries[at];
  const items = [secret];
  pushPairs(items, at, siblings(pool.entries, at));
  items.push(entry.owner);
  items.push(encodeScriptNum(entry.start));
  items.push(encodeScriptNum(entry.count));
  items.push(encodeScriptNum(3));
  return items;
}

export function unwindWitness(pool) {
  const index = pool.entries.length - 1;
  if (index < 0) throw new Error('There is no purchase to return.');
  const entry = pool.entries[index];
  const items = [];
  pushPairs(items, index, siblings(pool.entries, index));
  pushPairs(items, index, siblings(pool.entries, index));
  items.push(entry.owner);
  items.push(encodeScriptNum(entry.start));
  items.push(encodeScriptNum(entry.count));
  const flags = bits(index);
  for (let depth = DEPTH - 1; depth >= 0; depth -= 1) items.push(encodeScriptNum(flags[depth]));
  items.push(encodeScriptNum(4));
  return items;
}

export function payloadFor(pool) {
  if (pool?.roster === false) {
    if (!(pool.stateBytes instanceof Uint8Array) || pool.stateBytes.length !== 144) {
      throw new Error('The purchase list is committed in the draw state. This page does not list those keys.');
    }
    return pool.stateBytes;
  }
  return encodeState(pool);
}

export function poolFromPayload(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length !== 144) {
    throw new Error('This payment does not carry the draw state.');
  }
  const tickets = readU64(bytes, 0);
  const prize = readU64(bytes, 8);
  const fee = readU64(bytes, 16);
  const entryCount = readU64(bytes, 24);
  const root = bytes.slice(32, 64);
  const creator = bytes.slice(64, 96);
  const commitment = bytes.slice(96, 128);
  const refundAfter = readU64(bytes, 128);
  const seed = readU64(bytes, 136);
  if (entryCount > 1024n) throw new Error('The draw state names too many purchases.');
  if (bytesToHex(creator) !== CREATOR_HEX || bytesToHex(commitment) !== COMMITMENT_HEX) {
    throw new Error('This coin is not the 10,000 KAS draw.');
  }
  if (entryCount !== 0n) {
    return {
      tickets,
      prize,
      fee,
      entries: [],
      creator,
      commitment,
      refundAfter,
      seed,
      roster: false,
      stateBytes: bytes.slice(),
    };
  }
  if (bytesToHex(root) !== bytesToHex(merkleRoot([]))) {
    throw new Error('The purchase list does not match the draw root.');
  }
  return { tickets, prize, fee, entries: [], creator, commitment, refundAfter, seed, roster: true };
}

export function sameBytes(left, right) {
  if (left.length !== right.length) return false;
  for (let i = 0; i < left.length; i += 1) if (left[i] !== right[i]) return false;
  return true;
}
