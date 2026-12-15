// Lucky Kaspian: fifty tickets of 1 KAS. Winner 49 KAS, fee 1 KAS, seed 2 KAS returns.

import { blake2b } from '@noble/hashes/blake2b';
import { bytesToHex, hexToBytes, pushData } from './redeemer/covenantRedeemer.js';
import { encodeKaspaAddress, ADDRESS_VERSION } from './multiparty/kaspaAddress.js';

export const TICKETS = 50;
export const TICKET_SOMPI = 100_000_000n;
export const TARGET_SOMPI = TICKET_SOMPI * BigInt(TICKETS);
export const SEED_SOMPI = 200_000_000n;
export const WINNER_SOMPI = 4900000000n;
export const FEE_SOMPI = 100000000n;
export const STATE_LEN = 8 + TICKETS * 64;
// OP_PUSHDATA2 of STATE_LEN. A copied 648-byte (ten-seat) header made every
// ticket buy reconstruct the next lock as a different script than the wallet
// actually funded, so Kaspa refused the spend.
export const BOARD_PUSH_PREFIX = Uint8Array.from([
  0x4d,
  STATE_LEN & 0xff,
  (STATE_LEN >> 8) & 0xff,
]);
const STATE_HEADER = BOARD_PUSH_PREFIX;
const DIGEST_MASK = Uint8Array.from([0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0x7f]);
const LOCK_TIME_THRESHOLD = 500_000_000_000n;

const OP = {
  If: 0x63, Else: 0x67, EndIf: 0x68, Verify: 0x69, Drop: 0x75, Dup: 0x76,
  Pick: 0x79, Roll: 0x7a, Swap: 0x7c, Cat: 0x7e, Substr: 0x7f, Size: 0x82,
  Equal: 0x87, EqualVerify: 0x88, And: 0x84, Not: 0x91, Add: 0x93, Sub: 0x94,
  Mul: 0x95, Mod: 0x97, BoolOr: 0x9b, NumEqual: 0x9c, NumEqualVerify: 0x9d,
  LessThan: 0x9f, Blake2b: 0xaa, CheckLockTimeVerify: 0xb0,
  TxOutputCount: 0xb4, TxInputIndex: 0xb9, TxInputAmount: 0xbe,
  TxOutputAmount: 0xc2, TxOutputSpk: 0xc3, Num2Bin: 0xcd, Bin2Num: 0xce, Nop: 0x61,
};

const blake = (bytes) => blake2b(bytes, { dkLen: 32 });

function concat(...parts) {
  let len = 0;
  for (const part of parts) len += part.length;
  const out = new Uint8Array(len);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function encodeScriptNum(from) {
  const sign = from < 0n ? -1n : 1n;
  let positive = from < 0n ? -from : from;
  const number = [];
  let lastSaturated = false;
  while (true) {
    if (positive === 0n) {
      if (lastSaturated) number.push(0);
      break;
    }
    const value = Number(positive & 0xffn);
    lastSaturated = (value & 0x80) !== 0;
    positive >>= 8n;
    number.push(value);
  }
  if (sign === -1n) {
    if (!number.length) throw new Error('negative zero has no byte');
    number[number.length - 1] |= 0x80;
  }
  return Uint8Array.from(number);
}

function pushNum(out, n) {
  const v = BigInt(n);
  if (v === 0n) {
    out.push(0x00);
    return;
  }
  if (v >= 1n && v <= 16n) {
    out.push(0x50 + Number(v));
    return;
  }
  const encoded = encodeScriptNum(v);
  out.push(...pushData(encoded));
}

function roll(out, n) {
  pushNum(out, n);
  out.push(OP.Roll);
}

function pick(out, n) {
  pushNum(out, n);
  out.push(OP.Pick);
}

export function blake2b256(data) {
  return blake(typeof data === 'string' ? new TextEncoder().encode(data) : data);
}

export function emptyBoard() {
  return { slots: Array.from({ length: TICKETS }, () => null) };
}

export function filledCount(board) {
  return board.slots.filter(Boolean).length;
}

export function drawIndex(board, creatorSecret, ticketSecrets) {
  const n = filledCount(board);
  if (n === 0 || ticketSecrets.length !== n) throw new Error('every sold ticket must be opened');
  let acc = Array.from(blake2b256(creatorSecret));
  for (let i = 0; i < n; i += 1) {
    const secret = ticketSecrets[i];
    const slot = board.slots[i];
    const hash = blake2b256(secret);
    if (![...hash].every((b, j) => b === slot.secretHash[j])) {
      throw new Error('a ticket secret does not match its commitment');
    }
    acc = Array.from(blake2b256(Uint8Array.from([...acc, ...secret])));
  }
  acc[7] &= 0x7f;
  const nLe = acc.slice(0, 8);
  let value = 0n;
  for (let i = 7; i >= 0; i -= 1) value = (value << 8n) + BigInt(nLe[i]);
  return Number(value % BigInt(n));
}

export function buyBoard(board, owner, secretHash) {
  const filled = filledCount(board);
  if (filled >= TICKETS) throw new Error('the draw is full');
  const next = { slots: board.slots.map((slot) => (slot ? { ...slot } : null)) };
  next.slots[filled] = { owner: Uint8Array.from(owner), secretHash: Uint8Array.from(secretHash) };
  return next;
}

export function encodeBoard(board) {
  const out = new Uint8Array(STATE_LEN);
  const filled = filledCount(board);
  const view = new DataView(out.buffer);
  view.setBigUint64(0, BigInt(filled), true);
  for (let i = 0; i < TICKETS; i += 1) {
    const slot = board.slots[i];
    if (!slot) continue;
    const at = 8 + i * 64;
    out.set(slot.owner, at);
    out.set(slot.secretHash, at + 32);
  }
  return out;
}

export function p2pkSpk(owner) {
  return concat(Uint8Array.from([0x00, 0x00, 0x20]), owner, Uint8Array.from([0xac]));
}

export function p2pkScriptHex(owner) {
  const key = owner instanceof Uint8Array ? owner : hexToBytes(owner);
  return `20${bytesToHex(key)}ac`;
}

function requireOutput(s, index, amount) {
  pushNum(s, index);
  s.push(OP.TxOutputAmount);
  pushNum(s, amount);
  s.push(OP.NumEqualVerify);
  pushNum(s, index);
  s.push(OP.TxOutputSpk);
  s.push(OP.EqualVerify);
}

function emitBuy(s) {
  pick(s, 3);
  s.push(OP.Size);
  pushNum(s, 32);
  s.push(OP.NumEqualVerify);
  s.push(...pushData(new Uint8Array(32)));
  s.push(OP.Equal);
  s.push(OP.Not);
  s.push(OP.Verify);

  pick(s, 2);
  s.push(OP.Size);
  pushNum(s, 32);
  s.push(OP.NumEqualVerify);
  s.push(OP.Drop);

  pick(s, 1);
  pushNum(s, 0);
  pushNum(s, 8);
  s.push(OP.Substr);
  s.push(OP.Bin2Num);
  s.push(OP.Dup);
  pushNum(s, TICKETS);
  s.push(OP.LessThan);
  s.push(OP.Verify);

  s.push(OP.TxInputIndex);
  s.push(OP.TxInputAmount);
  pushNum(s, TICKET_SOMPI);
  s.push(OP.Add);
  pushNum(s, 0);
  s.push(OP.TxOutputAmount);
  s.push(OP.NumEqualVerify);

  s.push(OP.TxOutputCount);
  s.push(OP.Dup);
  pushNum(s, 1);
  s.push(OP.NumEqual);
  s.push(OP.Swap);
  pushNum(s, 2);
  s.push(OP.NumEqual);
  s.push(OP.BoolOr);
  s.push(OP.Verify);
  return emitBuyScript(s);
}

function emitBuyScript(s) {
  s.push(OP.Dup);
  pushNum(s, 64);
  s.push(OP.Mul);
  pushNum(s, 8);
  s.push(OP.Add);
  roll(s, 5);
  roll(s, 5);
  s.push(OP.Cat);

  pick(s, 1);
  pushNum(s, 64);
  s.push(OP.Add);
  pick(s, 5);
  pick(s, 3);
  roll(s, 2);
  s.push(OP.Substr);
  s.push(...pushData(new Uint8Array(64)));
  s.push(OP.EqualVerify);

  pick(s, 2);
  pushNum(s, 1);
  s.push(OP.Add);
  pushNum(s, 8);
  s.push(OP.Num2Bin);

  pick(s, 5);
  pushNum(s, 8);
  pick(s, 4);
  s.push(OP.Substr);

  pick(s, 3);
  pushNum(s, 64);
  s.push(OP.Add);
  pick(s, 7);
  s.push(OP.Swap);
  pushNum(s, STATE_LEN);
  s.push(OP.Substr);

  roll(s, 2);
  roll(s, 2);
  s.push(OP.Cat);
  s.push(OP.Swap);
  roll(s, 2);
  s.push(OP.Swap);
  s.push(OP.Cat);
  s.push(OP.Cat);

  s.push(OP.Swap);
  s.push(OP.Drop);
  s.push(OP.Swap);
  s.push(OP.Drop);
  roll(s, 2);
  s.push(OP.Drop);

  s.push(...pushData(STATE_HEADER));
  s.push(OP.Swap);
  s.push(OP.Cat);
  s.push(OP.Swap);
  s.push(OP.Dup);
  const patchAt = s.length + 2;
  s.push(0x03, 0x4d, 0x00, 0x00);
  s.push(OP.Swap);
  s.push(OP.Cat);
  s.push(OP.Swap);
  s.push(OP.Cat);
  s.push(OP.Cat);
  s.push(OP.Blake2b);
  s.push(...pushData(Uint8Array.from([0x00, 0x00, OP.Blake2b, 0x20])));
  s.push(OP.Swap);
  s.push(OP.Cat);
  s.push(...pushData(Uint8Array.from([OP.Equal])));
  s.push(OP.Cat);
  pushNum(s, 0);
  s.push(OP.TxOutputSpk);
  s.push(OP.EqualVerify);
  pushNum(s, 1);
  return patchAt;
}

function emitDraw(s, terms) {
  s.push(OP.Drop);
  s.push(OP.Dup);
  pushNum(s, 0);
  pushNum(s, 8);
  s.push(OP.Substr);
  s.push(OP.Bin2Num);
  pushNum(s, TICKETS);
  s.push(OP.NumEqualVerify);

  s.push(OP.TxInputIndex);
  s.push(OP.TxInputAmount);
  pushNum(s, terms.seedSompi + TARGET_SOMPI);
  s.push(OP.NumEqualVerify);

  s.push(OP.TxOutputCount);
  s.push(OP.Dup);
  pushNum(s, 3);
  s.push(OP.NumEqual);
  s.push(OP.Swap);
  pushNum(s, 4);
  s.push(OP.NumEqual);
  s.push(OP.BoolOr);
  s.push(OP.Verify);

  s.push(OP.Swap);
  s.push(OP.Dup);
  s.push(OP.Blake2b);
  s.push(OP.Dup);
  s.push(...pushData(terms.commitment));
  s.push(OP.EqualVerify);
  s.push(OP.Swap);
  s.push(OP.Drop);

  for (let i = 0; i < TICKETS; i += 1) {
    roll(s, 2);
    s.push(OP.Dup);
    s.push(OP.Blake2b);
    pick(s, 3);
    const start = 40 + i * 64;
    pushNum(s, start);
    pushNum(s, start + 32);
    s.push(OP.Substr);
    s.push(OP.EqualVerify);
    s.push(OP.Cat);
    s.push(OP.Blake2b);
  }

  s.push(OP.Dup);
  pushNum(s, 0);
  pushNum(s, 8);
  s.push(OP.Substr);
  s.push(...pushData(DIGEST_MASK));
  s.push(OP.And);
  s.push(OP.Bin2Num);
  pushNum(s, TICKETS);
  s.push(OP.Mod);
  s.push(OP.Swap);
  s.push(OP.Drop);

  s.push(OP.Dup);
  pushNum(s, 64);
  s.push(OP.Mul);
  pushNum(s, 8);
  s.push(OP.Add);
  pick(s, 2);
  s.push(OP.Swap);
  s.push(OP.Dup);
  pushNum(s, 32);
  s.push(OP.Add);
  s.push(OP.Substr);
  roll(s, 2);
  s.push(OP.Drop);
  s.push(OP.Swap);
  s.push(OP.Drop);

  s.push(...pushData(Uint8Array.from([0x00, 0x00, 0x20])));
  s.push(OP.Swap);
  s.push(OP.Cat);
  s.push(...pushData(Uint8Array.from([0xac])));
  s.push(OP.Cat);
  requireOutput(s, 0, WINNER_SOMPI);

  s.push(...pushData(p2pkSpk(terms.feeKey)));
  requireOutput(s, 1, FEE_SOMPI);

  s.push(...pushData(p2pkSpk(terms.creator)));
  requireOutput(s, 2, terms.seedSompi);
  pushNum(s, 1);
}

function emitRefund(s, terms) {
  s.push(OP.Drop);
  s.push(OP.Dup);
  pushNum(s, 0);
  pushNum(s, 8);
  s.push(OP.Substr);
  s.push(OP.Bin2Num);
  s.push(OP.Dup);
  pushNum(s, TICKETS + 1);
  s.push(OP.LessThan);
  s.push(OP.Verify);

  pushNum(s, terms.refundAfter);
  s.push(OP.CheckLockTimeVerify);

  s.push(OP.Dup);
  pushNum(s, TICKET_SOMPI);
  s.push(OP.Mul);
  pushNum(s, terms.seedSompi);
  s.push(OP.Add);
  s.push(OP.TxInputIndex);
  s.push(OP.TxInputAmount);
  s.push(OP.NumEqualVerify);

  s.push(OP.Dup);
  pushNum(s, 1);
  s.push(OP.Add);
  s.push(OP.TxOutputCount);
  s.push(OP.Swap);
  s.push(OP.Sub);
  s.push(OP.Dup);
  pushNum(s, 0);
  s.push(OP.NumEqual);
  s.push(OP.Swap);
  pushNum(s, 1);
  s.push(OP.NumEqual);
  s.push(OP.BoolOr);
  s.push(OP.Verify);

  for (let i = 0; i < TICKETS; i += 1) {
    pushNum(s, i);
    pick(s, 1);
    s.push(OP.LessThan);
    s.push(OP.If);
    pick(s, 1);
    const start = 8 + i * 64;
    pushNum(s, start);
    pushNum(s, start + 32);
    s.push(OP.Substr);
    s.push(...pushData(Uint8Array.from([0x00, 0x00, 0x20])));
    s.push(OP.Swap);
    s.push(OP.Cat);
    s.push(...pushData(Uint8Array.from([0xac])));
    s.push(OP.Cat);
    requireOutput(s, i, TICKET_SOMPI);
    s.push(OP.EndIf);
  }

  s.push(OP.Dup);
  s.push(OP.TxOutputAmount);
  pushNum(s, terms.seedSompi);
  s.push(OP.NumEqualVerify);
  s.push(OP.Dup);
  s.push(OP.TxOutputSpk);
  s.push(...pushData(p2pkSpk(terms.creator)));
  s.push(OP.EqualVerify);
  s.push(OP.Drop);
  s.push(OP.Drop);
  pushNum(s, 1);
}

function emitCode(terms) {
  const s = [];
  roll(s, 2);
  s.push(OP.If);
  const patchAt = emitBuy(s);
  s.push(OP.Else);
  roll(s, 2);
  s.push(OP.If);
  emitDraw(s, terms);
  s.push(OP.Else);
  emitRefund(s, terms);
  s.push(OP.EndIf);
  s.push(OP.EndIf);
  while (s.length <= 255) s.push(OP.Nop);
  if (s.length > 0xffff) throw new Error('rule bytes do not fit a two-byte push');
  const n = s.length;
  s[patchAt] = n & 0xff;
  s[patchAt + 1] = (n >> 8) & 0xff;
  return Uint8Array.from(s);
}

export function redeemRaffle(board, terms) {
  if (board.slots.length !== TICKETS) throw new Error('board must hold 50 tickets');
  if (terms.seedSompi < 10000n) throw new Error('seed must clear the dust floor');
  if (terms.refundAfter === 0n || terms.refundAfter >= LOCK_TIME_THRESHOLD) {
    throw new Error('refund score must be a DAA score');
  }
  const code = emitCode(terms);
  return concat(pushData(encodeBoard(board)), pushData(code), code);
}

export function p2shScriptHex(redeem) {
  const hash = blake(redeem);
  return `aa20${bytesToHex(hash)}87`;
}

export function p2shAddress(redeem) {
  return encodeKaspaAddress(blake(redeem), { version: ADDRESS_VERSION.SCRIPT_HASH });
}

export function signatureScript(redeem, witnessItems) {
  const parts = witnessItems.map((item) => pushData(item instanceof Uint8Array ? item : Uint8Array.from(item)));
  parts.push(pushData(redeem));
  return concat(...parts);
}

export function buyWitness(owner, secretHash) {
  return [Uint8Array.from(owner), Uint8Array.from(secretHash), Uint8Array.from([1])];
}

export function refundWitness() {
  return [new Uint8Array(), new Uint8Array()];
}

export function drawWitness(creatorSecret, ticketSecrets) {
  const items = [];
  for (let i = ticketSecrets.length - 1; i >= 0; i -= 1) items.push(Uint8Array.from(ticketSecrets[i]));
  items.push(Uint8Array.from(creatorSecret));
  items.push(Uint8Array.from([1]));
  items.push(new Uint8Array());
  return items;
}

export function covenantValue(filled, seedSompi = SEED_SOMPI) {
  return seedSompi + TICKET_SOMPI * BigInt(filled);
}

export function termsFrom(creator, feeKey, commitment, refundAfter, seedSompi = SEED_SOMPI) {
  return {
    creator: Uint8Array.from(creator),
    feeKey: Uint8Array.from(feeKey),
    commitment: Uint8Array.from(commitment),
    refundAfter: BigInt(refundAfter),
    seedSompi: BigInt(seedSompi),
  };
}

function readPush(bytes, i) {
  if (i >= bytes.length) return null;
  const op = bytes[i];
  if (op === 0x00) return { at: i + 1, data: new Uint8Array() };
  if (op > 0 && op <= 75) {
    const end = i + 1 + op;
    if (end > bytes.length) return null;
    return { at: end, data: bytes.slice(i + 1, end) };
  }
  if (op === 0x4c) {
    if (i + 2 > bytes.length) return null;
    const n = bytes[i + 1];
    const end = i + 2 + n;
    if (end > bytes.length) return null;
    return { at: end, data: bytes.slice(i + 2, end) };
  }
  if (op === 0x4d) {
    if (i + 3 > bytes.length) return null;
    const n = bytes[i + 1] | (bytes[i + 2] << 8);
    const end = i + 3 + n;
    if (end > bytes.length) return null;
    return { at: end, data: bytes.slice(i + 3, end) };
  }
  return null;
}

function decodeScriptNum(bytes) {
  if (!bytes.length) return 0n;
  let n = 0n;
  for (let i = 0; i < bytes.length; i += 1) n |= BigInt(bytes[i]) << (8n * BigInt(i));
  const last = bytes[bytes.length - 1];
  if (last & 0x80) {
    n &= ~(0x80n << (8n * BigInt(bytes.length - 1)));
    n = -n;
  }
  return n;
}

export function decodeBoard(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length < STATE_LEN) {
    throw new Error('board state is short');
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, STATE_LEN);
  const filled = Number(view.getBigUint64(0, true));
  const slots = [];
  for (let i = 0; i < TICKETS; i += 1) {
    const at = 8 + i * 64;
    const owner = bytes.slice(at, at + 32);
    const secretHash = bytes.slice(at + 32, at + 64);
    const empty = owner.every((b) => b === 0) && secretHash.every((b) => b === 0);
    slots.push(i < filled && !empty ? { owner, secretHash } : null);
  }
  while (slots.length < TICKETS) slots.push(null);
  return { slots };
}

export function decodeRaffleRedeem(redeem) {
  const bytes = redeem instanceof Uint8Array ? redeem : hexToBytes(redeem);
  const first = readPush(bytes, 0);
  if (!first || first.data.length !== STATE_LEN) {
    throw new Error('not a ten-seat raffle redeem');
  }
  const board = decodeBoard(first.data);
  const second = readPush(bytes, first.at);
  if (!second) throw new Error('raffle redeem has no rule body');
  const code = second.data;
  let commitment = null;
  const keys = [];
  let refundAfter = 0n;
  for (let i = 0; i < code.length; ) {
    const push = readPush(code, i);
    if (!push) {
      i += 1;
      continue;
    }
    if (push.data.length === 32 && !push.data.every((b) => b === 0) && !commitment) {
      commitment = push.data;
    }
    if (
      push.data.length === 36
      && push.data[0] === 0x00
      && push.data[1] === 0x00
      && push.data[2] === 0x20
      && push.data[35] === 0xac
    ) {
      keys.push(push.data.slice(3, 35));
    }
    if (code[push.at] === OP.CheckLockTimeVerify && push.data.length > 0 && push.data.length <= 8) {
      refundAfter = decodeScriptNum(push.data);
    }
    i = push.at;
  }
  if (!commitment || keys.length < 2 || refundAfter <= 0n) {
    throw new Error('raffle redeem is missing creator terms');
  }
  return {
    board,
    terms: termsFrom(keys[1], keys[0], commitment, refundAfter, SEED_SOMPI),
  };
}
