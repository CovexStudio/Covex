// One market, two sides, a frozen roster.
// A losing base stake stays in the settlement. Only the cushion half of an
// optional extra comes back to that owner. The 2 percent fee is its own output.
// This is not a product deploy kind. It does not broadcast.

import { blake2b } from '@noble/hashes/blake2b';
import { pushData } from './redeemer/covenantRedeemer.js';

export const MAX_CUSHION_POSITIONS = 2;
export const CUSHION_BPS = 5000n;
export const BOOST_BPS = 2500n;
export const MARKET_FEE_BPS = 200n;
export const MINER_FEE_SOMPI = 20000n;
export const SCRIPT_ELEMENT_LIMIT = 520;
// Set after an engine replay of the pinned redeem. A different byte string stays closed.
export const CUSHION_ENGINE_ACCEPTED = true;
export const TESTED_CUSHION_REDEEM_HEX = 'aa7620fc14ac676780c40e5cfeb5b8701b14761a89b5519eaf663b29e7f8abbdc72195876375b4529d00c2040084d7179d00c3240000200000000000000000000000000000000000000000000000000000000000000009ac8851c205e0f53f90049d51c3240000200000000000000000000000000000000000000000000000000000000000000001ac8867762093975daacc7360e49e74d3e23b95cc2bb5a09a9587d33b8668be8f39eabcf3f2876375b4539d00c2040084d7179d00c3240000200000000000000000000000000000000000000000000000000000000000000009ac8851c20500f90295009d51c3240000200000000000000000000000000000000000000000000000000000000000000001ac8852c205e0fc3cfb039d52c3240000200000000000000000000000000000000000000000000000000000000000000002ac886720f61c8007e924f13038d654deb19c2193f10928aa39d6f938be2c341fedd66d3088b4529d00c20500e40b54029d00c3240000200000000000000000000000000000000000000000000000000000000000000001ac8851c205e0950b54029d51c3240000200000000000000000000000000000000000000000000000000000000000000002ac886868b3529d00be0500e40b54029d51be0500e40b54029d51';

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

function hashOf(value, label) {
  const raw = value instanceof Uint8Array ? value : Uint8Array.from(value);
  if (raw.length !== 32) fail(`${label} is 32 bytes.`);
  return raw;
}

function normalize(positions) {
  const rows = Array.isArray(positions) ? positions : [];
  if (rows.length < 1 || rows.length > MAX_CUSHION_POSITIONS) {
    fail(`This market list holds at most ${MAX_CUSHION_POSITIONS} positions.`);
  }
  const sides = new Set();
  const out = rows.map((row) => {
    const side = row.side;
    if (side !== 0 && side !== 1) fail('A position names side 0 or side 1.');
    sides.add(side);
    const stake = u64(row.stake);
    const extra = u64(row.extra || 0);
    if (stake <= 0n) fail('A base amount is required.');
    return { owner: ownerOf(row.owner), side, stake, extra, locked: stake + extra };
  });
  if (sides.size !== 2) fail('This market has two sides.');
  return out;
}

function splitByWeight(weights, distributable) {
  const sum = weights.reduce((total, weight) => total + weight, 0n);
  if (sum <= 0n || distributable < 0n) fail('The settlement has nothing to pay.');
  let used = 0n;
  return weights.map((weight, index) => {
    if (index === weights.length - 1) return distributable - used;
    const part = weight * distributable / sum;
    used += part;
    return part;
  });
}

/**
 * Exact sompi each output must pay.
 * The base stake of a losing side is not returned.
 * The cushion is half of that side's optional extra, and only that half.
 * The fee output is 2 percent of everything locked. The split is the arguments
 * of this call. A later page cannot change them.
 */
export function cushionSettlement({ positions, winningSide, minerFee = MINER_FEE_SOMPI }) {
  const rows = normalize(positions);
  if (winningSide !== 0 && winningSide !== 1) fail('The winning side is 0 or 1.');
  const fee = u64(minerFee);
  const locked = rows.reduce((total, row) => total + row.locked, 0n);
  const marketFee = locked * MARKET_FEE_BPS / 10000n;
  const losers = rows.filter((row) => row.side !== winningSide);
  const winners = rows.filter((row) => row.side === winningSide);
  if (winners.length < 1) fail('The winning side has no position.');
  const cushions = losers.map((row) => ({
    owner: row.owner,
    amount: row.extra * CUSHION_BPS / 10000n,
  })).filter((row) => row.amount > 0n);
  const cushionSum = cushions.reduce((total, row) => total + row.amount, 0n);
  const distributable = locked - marketFee - cushionSum - fee;
  if (distributable <= 0n || marketFee <= 0n) fail('The fee leaves nothing to settle.');
  const weights = winners.map((row) => row.stake + row.extra * BOOST_BPS / 10000n);
  const shares = splitByWeight(weights, distributable);
  if (shares.some((amount) => amount <= 0n)) fail('A winning share rounded to zero.');
  return {
    locked,
    marketFee,
    minerFee: fee,
    cushions,
    winners: winners.map((row, index) => ({ owner: row.owner, amount: shares[index], weight: weights[index] })),
    rows,
  };
}

/** A silent outcome returns each locked amount, minus the miner fee on the last output. */
export function cushionRefund(positions, minerFee = MINER_FEE_SOMPI) {
  const rows = normalize(positions);
  const fee = u64(minerFee);
  const outputs = rows.map((row) => ({ owner: row.owner, amount: row.locked }));
  outputs[outputs.length - 1].amount -= fee;
  if (outputs.some((row) => row.amount <= 0n)) fail('A position is too small to return after the fee.');
  return outputs;
}

function emitOutputs(script, outputs) {
  script.byte(OP_TX_OUTPUT_COUNT);
  script.i64(outputs.length);
  script.byte(OP_NUM_EQUAL_VERIFY);
  outputs.forEach((row, index) => {
    script.i64(index);
    script.byte(OP_TX_OUTPUT_AMOUNT);
    script.i64(row.amount);
    script.byte(OP_NUM_EQUAL_VERIFY);
    script.i64(index);
    script.byte(OP_TX_OUTPUT_SPK);
    script.p2pk(row.owner);
    script.byte(OP_EQUAL_VERIFY);
  });
}

function settlementOutputs(paid, feeOwner) {
  return [
    { owner: feeOwner, amount: paid.marketFee },
    ...paid.cushions,
    ...paid.winners,
  ];
}

/**
 * Redeem for one frozen roster. Either side, or the silent hash, pays the
 * outputs this function already computed. A longer list does not get a script.
 */
export function compileCushionMarket({ positions, feeOwner, hSide0, hSide1, hRefund, minerFee = MINER_FEE_SOMPI }) {
  const left = hashOf(hSide0, 'Side 0 hash');
  const right = hashOf(hSide1, 'Side 1 hash');
  const silent = hashOf(hRefund, 'Silent hash');
  const hashes = [left, right, silent].map(bytesToHex);
  if (new Set(hashes).size !== 3) fail('The three outcome hashes are not distinct.');
  const feeKey = ownerOf(feeOwner);
  const side0 = cushionSettlement({ positions, winningSide: 0, minerFee });
  const side1 = cushionSettlement({ positions, winningSide: 1, minerFee });
  const refund = cushionRefund(positions, minerFee);
  const script = new Writer();
  script.byte(OP_BLAKE2B);
  script.byte(0x76);
  script.data(left);
  script.byte(OP_EQUAL);
  script.byte(OP_IF);
  script.byte(0x75);
  emitOutputs(script, settlementOutputs(side0, feeKey));
  script.byte(OP_ELSE);
  script.byte(0x76);
  script.data(right);
  script.byte(OP_EQUAL);
  script.byte(OP_IF);
  script.byte(0x75);
  emitOutputs(script, settlementOutputs(side1, feeKey));
  script.byte(OP_ELSE);
  script.data(silent);
  script.byte(OP_EQUAL_VERIFY);
  emitOutputs(script, refund);
  script.byte(OP_ENDIF);
  script.byte(OP_ENDIF);
  const rows = side0.rows;
  script.byte(OP_TX_INPUT_COUNT);
  script.i64(rows.length);
  script.byte(OP_NUM_EQUAL_VERIFY);
  rows.forEach((row, index) => {
    script.i64(index);
    script.byte(OP_TX_INPUT_AMOUNT);
    script.i64(row.locked);
    script.byte(OP_NUM_EQUAL_VERIFY);
  });
  script.byte(OP_TRUE);
  const redeem = script.finish();
  if (redeem.length > SCRIPT_ELEMENT_LIMIT) {
    fail('This market script does not fit one script element. This page does not build that transaction.');
  }
  return {
    redeem,
    redeemHex: bytesToHex(redeem),
    side0,
    side1,
    refund,
    minerFee: u64(minerFee),
  };
}

export function cushionWitness(secret) {
  const raw = secret instanceof Uint8Array ? secret : Uint8Array.from(secret);
  if (raw.length !== 32) fail('The secret must be 32 bytes.');
  return pushData(raw);
}

export function outcomeHash(secret) {
  const raw = secret instanceof Uint8Array ? secret : Uint8Array.from(secret);
  return blake2b(raw, { dkLen: 32 });
}

/** The wallet may prepare a signature only for the redeem the engine already spent. */
export function walletMaySignCushion(redeemHex) {
  if (CUSHION_ENGINE_ACCEPTED !== true || !TESTED_CUSHION_REDEEM_HEX) return false;
  return String(redeemHex || '').trim().toLowerCase() === TESTED_CUSHION_REDEEM_HEX;
}

/** Unsigned record. submit stays false. This function does not broadcast. */
export function unsignedCushionLock(redeemHex) {
  if (!walletMaySignCushion(redeemHex)) {
    fail('This market script stays closed until an engine spend of these exact bytes has been accepted. This page does not send KAS.');
  }
  return {
    redeemHex: TESTED_CUSHION_REDEEM_HEX,
    submit: false,
    sendsKas: false,
    transactionId: '',
  };
}
