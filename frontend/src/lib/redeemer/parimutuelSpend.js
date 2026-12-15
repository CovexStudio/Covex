// Parimutuel ticket. Every ticket in a market carries the same frozen roster.
//
// Settle spends every ticket in roster order. There is no winner signature.
// The preimage opens one of the two hashes, and the outputs are the amounts
// and keys baked into that arm, plus the baked fee when the script has one.
// Refund spends this ticket alone. The owner signs after the coin has aged.

import { blake2b } from '@noble/hashes/blake2b';
import {
  bytesToHex,
  hexToBytes,
  expectedP2shScriptHex,
} from './covenantRedeemer.js';
import { calcTxSighashHex } from './spendSighash.js';
import { requireKaspaWasm } from '../kasSigner.js';

const OP_IF = 0x63;
const OP_ELSE = 0x67;
const OP_ENDIF = 0x68;
const OP_BLAKE = 0xaa;
const OP_DUP = 0x76;
const OP_DROP = 0x75;
const OP_EQUAL = 0x87;
const OP_EQUAL_VERIFY = 0x88;
const OP_CHECKSIG = 0xac;
const OP_CSV = 0xb1;
const OP_TRUE = 0x51;
const OP_OUT_COUNT = 0xb4;
const OP_OUT_AMOUNT = 0xc2;
const OP_OUT_SPK = 0xc3;
const OP_IN_COUNT = 0xb3;
const OP_IN_AMOUNT = 0xbe;
const OP_NUM_EQ = 0x9d;

function walk(bytes) {
  const ops = [];
  let i = 0;
  while (i < bytes.length) {
    const op = bytes[i];
    let next = i + 1;
    let data = null;
    if (op >= 1 && op <= 75) {
      next = i + 1 + op;
      if (next > bytes.length) throw new Error('A data push runs past the end of the shared-pool script.');
      data = bytes.slice(i + 1, next);
    } else if (op === 0x4c || op === 0x4d || op === 0x4e) {
      throw new Error('This shared-pool script uses a long data push this reader does not accept.');
    }
    ops.push({ op, data });
    i = next;
  }
  return ops;
}

function num(op) {
  if (!op) throw new Error('The shared-pool script ended inside a number.');
  if (op.op === 0x00) return 0;
  if (op.op >= 0x51 && op.op <= 0x60) return op.op - 0x50;
  if (!op.data) throw new Error('The shared-pool script has a number this reader cannot decode.');
  let v = 0n;
  for (let i = op.data.length - 1; i >= 0; i -= 1) v = (v << 8n) | BigInt(op.data[i]);
  const n = Number(v);
  if (!Number.isSafeInteger(n) || n < 0) throw new Error('A number in the shared-pool script is not usable.');
  return n;
}

function keyFromSpk(op) {
  if (!op?.data || op.data.length !== 36 || op.data[2] !== 0x20 || op.data[35] !== OP_CHECKSIG) {
    throw new Error('A payout is not a 32-byte schnorr key.');
  }
  return bytesToHex(op.data.slice(3, 35));
}

function takeOutputs(ops, at) {
  if (ops[at]?.op !== OP_OUT_COUNT) throw new Error('The shared-pool payout is missing its output count.');
  const count = num(ops[at + 1]);
  if (ops[at + 2]?.op !== OP_NUM_EQ) throw new Error('The shared-pool payout does not check its output count.');
  const rows = [];
  let i = at + 3;
  for (let n = 0; n < count; n += 1) {
    const amount = num(ops[i + 2]);
    if (ops[i + 1]?.op !== OP_OUT_AMOUNT || ops[i + 3]?.op !== OP_NUM_EQ || ops[i + 5]?.op !== OP_OUT_SPK || ops[i + 7]?.op !== OP_EQUAL_VERIFY) {
      throw new Error('A shared-pool payout row is not amount then script.');
    }
    rows.push({ amount, key: keyFromSpk(ops[i + 6]) });
    i += 8;
  }
  return { rows, next: i };
}

function takeInputs(ops, at) {
  if (ops[at]?.op !== OP_IN_COUNT) throw new Error('The shared-pool script is missing its input count.');
  const count = num(ops[at + 1]);
  if (ops[at + 2]?.op !== OP_NUM_EQ) throw new Error('The shared-pool script does not check its input count.');
  const stakes = [];
  let i = at + 3;
  for (let n = 0; n < count; n += 1) {
    if (ops[i + 1]?.op !== OP_IN_AMOUNT || ops[i + 3]?.op !== OP_NUM_EQ) {
      throw new Error('A shared-pool input row is not an amount check.');
    }
    stakes.push(num(ops[i + 2]));
    i += 4;
  }
  return { stakes, next: i };
}

function splitFee(rows, otherRows) {
  const last = rows[rows.length - 1];
  const other = otherRows[otherRows.length - 1];
  if (last && other && last.key === other.key && last.amount === other.amount && rows.length > 1 && otherRows.length > 1) {
    return { winners: rows.slice(0, -1), fee: last };
  }
  return { winners: rows, fee: null };
}

export function parseParimutuel(redeemHex) {
  const ops = walk(hexToBytes(String(redeemHex || '').trim()));
  if (ops[0]?.op !== OP_IF || ops[1]?.op !== OP_BLAKE || ops[2]?.op !== OP_DUP || ops[5]?.op !== OP_IF || ops[6]?.op !== OP_DROP) {
    throw new Error('This is not a shared-pool ticket.');
  }
  if (ops[3]?.op !== 0x20 || ops[3].data?.length !== 32 || ops[4]?.op !== OP_EQUAL) {
    throw new Error('The YES hash is not where a shared-pool ticket keeps it.');
  }
  const hA = bytesToHex(ops[3].data);
  const yesBlock = takeOutputs(ops, 7);
  if (ops[yesBlock.next]?.op !== OP_ELSE) throw new Error('The shared-pool ticket has no NO arm.');
  const hBop = ops[yesBlock.next + 1];
  if (hBop?.op !== 0x20 || ops[yesBlock.next + 2]?.op !== OP_EQUAL_VERIFY) {
    throw new Error('The NO hash is not where a shared-pool ticket keeps it.');
  }
  const hB = bytesToHex(hBop.data);
  const noBlock = takeOutputs(ops, yesBlock.next + 3);
  if (ops[noBlock.next]?.op !== OP_ENDIF) throw new Error('The shared-pool payout arms are not closed.');
  const inputs = takeInputs(ops, noBlock.next + 1);
  if (ops[inputs.next]?.op !== OP_TRUE || ops[inputs.next + 1]?.op !== OP_ELSE) {
    throw new Error('The shared-pool settle arm does not end on the refund arm.');
  }
  const csvAt = ops.findIndex((op) => op.op === OP_CSV);
  if (csvAt < 1 || ops[csvAt + 2]?.op !== OP_CHECKSIG) throw new Error('The shared-pool refund is not an owner signature after the age.');
  const minSequence = num(ops[csvAt - 1]);
  const owner = bytesToHex(ops[csvAt + 1].data || new Uint8Array());
  if (owner.length !== 64) throw new Error('The shared-pool refund key is not 32 bytes.');
  const yesSplit = splitFee(yesBlock.rows, noBlock.rows);
  const noSplit = splitFee(noBlock.rows, yesBlock.rows);
  const yes = yesSplit.winners.map((row, i) => ({ key: row.key, payout: row.amount, stake: inputs.stakes[i] }));
  const no = noSplit.winners.map((row, i) => ({ key: row.key, payout: row.amount, stake: inputs.stakes[yes.length + i] }));
  if (yes.length + no.length !== inputs.stakes.length) {
    throw new Error('The shared-pool roster does not match its input list.');
  }
  if (yes.some((leg) => leg.stake == null) || no.some((leg) => leg.stake == null)) {
    throw new Error('A shared-pool ticket is missing a baked amount.');
  }
  return {
    hA, hB, owner, minSequence,
    yes, no,
    fee: yesSplit.fee,
  };
}

function imageOf(preimageHex) {
  const raw = String(preimageHex || '').trim().toLowerCase().replace(/^0x/, '');
  if (!/^[0-9a-f]+$/.test(raw) || raw.length < 2 || raw.length % 2 !== 0 || raw.length > 160) {
    throw new Error('The preimage must be 1 to 80 bytes of hex.');
  }
  return { raw, hash: bytesToHex(blake2b(hexToBytes(raw), { dkLen: 32 })) };
}

export function orderParimutuelTickets(parsed, tickets) {
  const roster = [...parsed.yes, ...parsed.no];
  if (!Array.isArray(tickets) || tickets.length < roster.length) {
    throw new Error(`This market has ${roster.length} tickets. Load every one.`);
  }
  const used = new Set();
  return roster.map((leg, i) => {
    const hit = tickets.findIndex((ticket, j) => {
      if (used.has(j)) return false;
      try {
        const theirs = parseParimutuel(ticket.redeemHex);
        return theirs.hA === parsed.hA && theirs.hB === parsed.hB
          && theirs.owner === leg.key && BigInt(ticket.amountSompi) === BigInt(leg.stake);
      } catch {
        return false;
      }
    });
    if (hit < 0) {
      throw new Error(`Seat ${i + 1} needs the ticket owned by ${leg.key} for ${leg.stake} sompi.`);
    }
    used.add(hit);
    return tickets[hit];
  });
}

export function parimutuelSettlementPlan({ redeemHex, tickets, preimageHex }) {
  const parsed = parseParimutuel(redeemHex);
  const image = imageOf(preimageHex);
  const yesWon = image.hash === parsed.hA;
  if (!yesWon && image.hash !== parsed.hB) throw new Error('That preimage opens neither committed hash.');
  const roster = [...parsed.yes, ...parsed.no];
  const ordered = orderParimutuelTickets(parsed, tickets);
  const winners = yesWon ? parsed.yes : parsed.no;
  const inputs = ordered.map((ticket, i) => {
    const leg = roster[i];
    const theirs = parseParimutuel(ticket.redeemHex);
    if (theirs.hA !== parsed.hA || theirs.hB !== parsed.hB) throw new Error('A loaded ticket belongs to a different market.');
    if (theirs.owner !== leg.key) throw new Error(`Ticket ${i + 1} is not the key baked at that roster seat.`);
    if (BigInt(ticket.amountSompi) !== BigInt(leg.stake)) {
      throw new Error(`Ticket ${i + 1} holds ${ticket.amountSompi} sompi. The script requires ${leg.stake}.`);
    }
    return {
      transactionId: String(ticket.txid).trim().toLowerCase(),
      index: Number(ticket.index),
      amountSompi: BigInt(ticket.amountSompi),
      redeemHex: ticket.redeemHex,
      sequence: 0n,
      sigOpCount: 1,
      prevSpkHex: expectedP2shScriptHex(hexToBytes(ticket.redeemHex)),
    };
  });
  const outputs = winners.map((leg) => ({ key: leg.key, amountSompi: BigInt(leg.payout) }));
  if (parsed.fee) outputs.push({ key: parsed.fee.key, amountSompi: BigInt(parsed.fee.amount) });
  const sighash = (inputIndex) => calcTxSighashHex({
    version: 0,
    inputs: inputs.map((inp) => ({
      transactionId: inp.transactionId,
      index: inp.index,
      amountSompi: inp.amountSompi,
      sequence: 0,
      sigOpCount: 1,
      prevSpkVersion: 0,
      prevSpkHex: inp.prevSpkHex,
    })),
    outputs: outputs.map((out) => ({
      valueSompi: out.amountSompi,
      scriptVersion: 0,
      scriptHex: `20${out.key}ac`,
    })),
    lockTime: 0,
    gas: 0,
    payloadHex: '',
    inputIndex,
  });
  return {
    yesWon,
    preimageHex: image.raw,
    owner: parsed.owner,
    minSequence: parsed.minSequence,
    inputs: inputs.map((inp, i) => ({ ...inp, sighash: sighash(i) })),
    outputs,
  };
}

export async function buildParimutuelTransaction(plan) {
  const k = await requireKaspaWasm();
  const { Transaction, payToScriptHashScript, payToAddressScript } = k;
  const { encodeKaspaAddress } = await import('../multiparty/kaspaAddress.js');
  const inputs = plan.inputs.map((inp) => {
    const outpoint = { transactionId: inp.transactionId, index: inp.index >>> 0 };
    return {
      previousOutpoint: outpoint,
      signatureScript: new Uint8Array(0),
      sequence: 0n,
      sigOpCount: 1,
      utxo: {
        outpoint,
        address: undefined,
        amount: inp.amountSompi,
        scriptPublicKey: payToScriptHashScript(hexToBytes(inp.redeemHex)),
        blockDaaScore: 0n,
        isCoinbase: false,
      },
    };
  });
  const outputs = plan.outputs.map((out) => ({
    value: out.amountSompi,
    scriptPublicKey: payToAddressScript(encodeKaspaAddress(hexToBytes(out.key))),
  }));
  return new Transaction({
    version: 0,
    inputs,
    outputs,
    lockTime: 0n,
    subnetworkId: new Uint8Array(20),
    gas: 0n,
    payload: new Uint8Array(0),
  });
}
