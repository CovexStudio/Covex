// A refund of a bounded position list. Each owner receives their own stake
// back, minus an equal share of the network fee. No owner receives another
// owner's stake. This is a different script from the eight-position pool.
// It does not broadcast, and it is not one of the product deploy kinds.

import { blake2b } from '@noble/hashes/blake2b';
import { pushData } from './redeemer/covenantRedeemer.js';

export const MAX_REFUND_POSITIONS = 4;
export const REFUND_FEE_SOMPI = 20000n;
export const SCRIPT_ELEMENT_LIMIT = 520;
// The local engine accepted a replay of this redeem. A different byte string stays closed.
export const BOUNDED_REFUND_ENGINE_ACCEPTED = true;
export const TESTED_REFUND_REDEEM_HEX = 'aa7620fc14ac676780c40e5cfeb5b8701b14761a89b5519eaf663b29e7f8abbdc72195876375672093975daacc7360e49e74d3e23b95cc2bb5a09a9587d33b8668be8f39eabcf3f28868b4549d00c203f8701e9d00c3240000200000000000000000000000000000000000000000000000000000000000000001ac8851c20338b32d9d51c3240000200000000000000000000000000000000000000000000000000000000000000002ac8852c20378f53c9d52c3240000200000000000000000000000000000000000000000000000000000000000000003ac8853c203b8374c9d53c3240000200000000000000000000000000000000000000000000000000000000000000004ac88b3549d00be0380841e9d51be03c0c62d9d52be0300093d9d53be03404b4c9d51bf00bf8852bf00bf8853bf00bf8851';

const OP_IF = 0x63;
const OP_ELSE = 0x67;
const OP_ENDIF = 0x68;
const OP_EQUAL = 0x87;
const OP_EQUAL_VERIFY = 0x88;
const OP_NUM_EQUAL_VERIFY = 0x9d;
const OP_BLAKE2B = 0xaa;
const OP_TRUE = 0x51;
const OP_TX_INPUT_COUNT = 0xb3;
const OP_TX_INPUT_AMOUNT = 0xbe;
const OP_TX_INPUT_SPK = 0xbf;
const OP_TX_OUTPUT_COUNT = 0xb4;
const OP_TX_OUTPUT_AMOUNT = 0xc2;
const OP_TX_OUTPUT_SPK = 0xc3;

function fail(message) {
  throw new Error(message);
}

function u64(value) {
  const n = typeof value === 'bigint' ? value : BigInt(value);
  if (n < 0n || n > 0xffffffffffffffffn) fail('An amount is out of range.');
  return n;
}

function bytesToHex(bytes) {
  let out = '';
  for (let i = 0; i < bytes.length; i += 1) out += bytes[i].toString(16).padStart(2, '0');
  return out;
}

function scriptNumber(n) {
  const v = u64(n);
  if (v === 0n) return new Uint8Array(0);
  const bytes = [];
  let rest = v;
  while (rest > 0n) {
    bytes.push(Number(rest & 0xffn));
    rest >>= 8n;
  }
  if (bytes[bytes.length - 1] & 0x80) bytes.push(0x00);
  return Uint8Array.from(bytes);
}

class Writer {
  constructor() {
    this.parts = [];
    this.length = 0;
  }

  byte(value) {
    this.parts.push(Uint8Array.of(value & 0xff));
    this.length += 1;
  }

  bytes(value) {
    this.parts.push(value);
    this.length += value.length;
  }

  data(value) {
    this.bytes(pushData(value));
  }

  i64(n) {
    const v = u64(n);
    if (v === 0n) {
      this.byte(0x00);
      return;
    }
    if (v >= 1n && v <= 16n) {
      this.byte(0x50 + Number(v));
      return;
    }
    this.data(scriptNumber(v));
  }

  p2pk(owner) {
    // Version u16, then the 34-byte pay-to-pubkey script. OpTxOutputSpk
    // pushes that whole public key, so the check is 36 bytes.
    const spk = new Uint8Array(36);
    spk[2] = 0x20;
    spk.set(owner, 3);
    spk[35] = 0xac;
    this.data(spk);
  }

  finish() {
    const out = new Uint8Array(this.length);
    let at = 0;
    for (const part of this.parts) {
      out.set(part, at);
      at += part.length;
    }
    return out;
  }
}

function ownerOf(value) {
  const key = value instanceof Uint8Array ? value : Uint8Array.from(value);
  if (key.length !== 32) fail('An owner key is 32 bytes.');
  return key;
}

/** What each owner receives. The stake comes back. The fee is split across the list. */
export function refundOutputs(positions, feeSompi = REFUND_FEE_SOMPI) {
  const rows = Array.isArray(positions) ? positions : [];
  if (rows.length < 1 || rows.length > MAX_REFUND_POSITIONS) {
    fail(`This refund list holds at most ${MAX_REFUND_POSITIONS} positions.`);
  }
  const fee = u64(feeSompi);
  const count = BigInt(rows.length);
  const share = fee / count;
  let left = fee - share * count;
  return rows.map((row, index) => {
    const stake = u64(row.stake);
    const extra = index === rows.length - 1 ? left : 0n;
    left = index === rows.length - 1 ? 0n : left;
    const back = stake - share - extra;
    if (back <= 0n) fail('A position is too small to return after the fee.');
    return { owner: ownerOf(row.owner), stake, amount: back };
  });
}

function emitSide(script, rows) {
  script.byte(OP_TX_OUTPUT_COUNT);
  script.i64(rows.length);
  script.byte(OP_NUM_EQUAL_VERIFY);
  rows.forEach((row, index) => {
    script.i64(index);
    script.byte(OP_TX_OUTPUT_AMOUNT);
    script.i64(row.amount);
    script.byte(OP_NUM_EQUAL_VERIFY);
    script.i64(index);
    script.byte(OP_TX_OUTPUT_SPK);
    script.p2pk(row.owner);
    script.byte(OP_EQUAL_VERIFY);
  });
  script.byte(OP_TX_INPUT_COUNT);
  script.i64(rows.length);
  script.byte(OP_NUM_EQUAL_VERIFY);
  rows.forEach((row, index) => {
    script.i64(index);
    script.byte(OP_TX_INPUT_AMOUNT);
    script.i64(row.stake);
    script.byte(OP_NUM_EQUAL_VERIFY);
  });
  for (let index = 1; index < rows.length; index += 1) {
    script.i64(index);
    script.byte(OP_TX_INPUT_SPK);
    script.i64(0);
    script.byte(OP_TX_INPUT_SPK);
    script.byte(OP_EQUAL_VERIFY);
  }
  script.byte(OP_TRUE);
}

/**
 * Redeem that returns every position's stake. Either outcome hash settles to
 * the same payments. The bytes must fit one script element.
 */
export function compileBoundedRefund({ positions, hA, hB, feeSompi = REFUND_FEE_SOMPI }) {
  const left = hA instanceof Uint8Array ? hA : Uint8Array.from(hA);
  const right = hB instanceof Uint8Array ? hB : Uint8Array.from(hB);
  if (left.length !== 32 || right.length !== 32) fail('Each outcome hash is 32 bytes.');
  if (bytesToHex(left) === bytesToHex(right)) fail('The two outcome hashes are the same.');
  const rows = refundOutputs(positions, feeSompi);
  const script = new Writer();
  script.byte(OP_BLAKE2B);
  script.byte(0x76);
  script.data(left);
  script.byte(OP_EQUAL);
  script.byte(OP_IF);
  script.byte(0x75);
  script.byte(OP_ELSE);
  script.data(right);
  script.byte(OP_EQUAL_VERIFY);
  script.byte(OP_ENDIF);
  emitSide(script, rows);
  const redeem = script.finish();
  if (redeem.length > SCRIPT_ELEMENT_LIMIT) {
    fail('This refund script does not fit one script element. This page does not build that transaction.');
  }
  return { redeem, redeemHex: bytesToHex(redeem), rows, feeSompi: u64(feeSompi) };
}

export function refundWitness(secret) {
  const raw = secret instanceof Uint8Array ? secret : Uint8Array.from(secret);
  if (raw.length !== 32) fail('The secret must be 32 bytes.');
  return pushData(raw);
}

export function outcomeHash(secret) {
  const raw = secret instanceof Uint8Array ? secret : Uint8Array.from(secret);
  return blake2b(raw, { dkLen: 32 });
}

/** The wallet may sign funding only for the redeem the engine already spent. */
export function walletMaySignRefund(redeemHex) {
  if (BOUNDED_REFUND_ENGINE_ACCEPTED !== true || !TESTED_REFUND_REDEEM_HEX) return false;
  return String(redeemHex || '').trim().toLowerCase() === TESTED_REFUND_REDEEM_HEX;
}

/** Unsigned funding record. submit stays false. This function does not broadcast. */
export function unsignedRefundLock(redeemHex) {
  if (!walletMaySignRefund(redeemHex)) {
    fail('This refund script stays closed until an engine spend of these exact bytes has been accepted. This page does not send KAS.');
  }
  return {
    redeemHex: TESTED_REFUND_REDEEM_HEX,
    submit: false,
    sendsKas: false,
    transactionId: '',
  };
}
