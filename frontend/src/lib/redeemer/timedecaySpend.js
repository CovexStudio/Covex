// A time-decaying multisig is two schnorr multisigs in one script:
//   OP_IF  <req_now-of-n>
//   OP_ELSE <lock_daa> OP_CHECKLOCKTIMEVERIFY <req_after-of-n>
//   OP_ENDIF
// The "now" witness is the higher quorum plus OP_TRUE. The "after" witness is
// the lower quorum plus OP_FALSE, and the transaction locktime must reach lock_daa.
// Both arms list the same keys. Anything else is refused rather than guessed.

import { bytesToHex, hexToBytes } from './covenantRedeemer.js';
import { parseMultisigRedeem } from '../multiparty/multisigSpend.js';

const OP_IF = 0x63;
const OP_ELSE = 0x67;
const OP_ENDIF = 0x68;
const OP_CLTV = 0xb0;
const OP_FALSE = 0x00;

function walk(bytes) {
  const ops = [];
  let i = 0;
  while (i < bytes.length) {
    const op = bytes[i];
    let next = i + 1;
    let data = null;
    if (op >= 1 && op <= 75) {
      next = i + 1 + op;
      if (next > bytes.length) throw new Error('A data push runs past the end of the time-decay script.');
      data = bytes.slice(i + 1, next);
    } else if (op === 0x4c || op === 0x4d || op === 0x4e) {
      throw new Error('This time-decay script uses a long data push this reader does not accept.');
    }
    ops.push({ op, i, next, data });
    i = next;
  }
  return ops;
}

function scriptNumber(data) {
  if (!data || data.length === 0) return 0;
  let v = 0n;
  for (let i = data.length - 1; i >= 0; i -= 1) v = (v << 8n) | BigInt(data[i]);
  const n = Number(v);
  if (!Number.isSafeInteger(n) || n < 0) throw new Error('The time-decay lock score is not a usable number.');
  return n;
}

function sameMembers(a, b) {
  return a.length === b.length && a.every((key, i) => key === b[i]);
}

/**
 * @param {string} redeemHex
 * @returns {{ lockDaa: number, now: { required: number, total: number, members: string[], hex: string }, after: { required: number, total: number, members: string[], hex: string } }}
 */
export function parseTimedecayRedeem(redeemHex) {
  const bytes = hexToBytes(String(redeemHex || '').trim());
  const ops = walk(bytes);
  if (ops.length < 4 || ops[0].op !== OP_IF) {
    throw new Error('This is not a time-decaying multisig: it does not open with OP_IF.');
  }
  let depth = 0;
  let elseAt = -1;
  let endAt = -1;
  for (const op of ops) {
    if (op.op === OP_IF) depth += 1;
    else if (op.op === OP_ELSE && depth === 1 && elseAt < 0) elseAt = op.i;
    else if (op.op === OP_ENDIF) {
      depth -= 1;
      if (depth === 0) { endAt = op.i; break; }
    }
  }
  if (elseAt < 0 || endAt < 0) {
    throw new Error('This is not a time-decaying multisig: the IF and ELSE arms are not closed.');
  }
  const nowHex = bytesToHex(bytes.slice(ops[0].next, elseAt));
  const afterOps = ops.filter((op) => op.i > elseAt && op.i < endAt);
  const cltv = afterOps.findIndex((op) => op.op === OP_CLTV);
  if (cltv < 1) throw new Error('The after arm has no DAA lock before its signatures.');
  const lockOp = afterOps[cltv - 1];
  const lockDaa = lockOp.op === OP_FALSE ? 0 : scriptNumber(lockOp.data);
  const afterStart = afterOps[cltv].next;
  const now = parseMultisigRedeem(nowHex);
  const after = parseMultisigRedeem(bytesToHex(bytes.slice(afterStart, endAt)));
  if (!sameMembers(now.members, after.members)) {
    throw new Error('The two time-decay arms name different keys. This page will not pick a set.');
  }
  if (!(after.required < now.required)) {
    throw new Error('The after arm must need fewer signatures than the now arm.');
  }
  return {
    lockDaa,
    now: { ...now, hex: nowHex },
    after: { ...after, hex: bytesToHex(bytes.slice(afterStart, endAt)) },
  };
}
