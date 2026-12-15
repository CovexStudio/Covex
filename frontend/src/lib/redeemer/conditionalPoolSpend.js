// Two-ticket conditional pool.
//
// Each ticket is its own covenant. Settling spends both coins in one transaction:
// the winning ticket takes the claim arm, the losing ticket takes the concede arm,
// and the single output is the sum of the two coins minus the fee baked into both
// scripts. The claim arm also requires that output to be the winning owner's key.
// The refund arm is one ticket, the owner key, after the coin has aged.

import { blake2b } from '@noble/hashes/blake2b';
import { schnorr } from '@noble/curves/secp256k1';
import {
  bytesToHex,
  hexToBytes,
  expectedP2shScriptHex,
} from './covenantRedeemer.js';
import { requireKaspaWasm } from '../kasSigner.js';
import { calcTxSighashHex, outputScriptForAddress } from './spendSighash.js';
import { encodeKaspaAddress } from '../multiparty/kaspaAddress.js';

const OP_IF = 0x63;
const OP_ELSE = 0x67;
const OP_BLAKE = 0xaa;
const OP_EQUAL_VERIFY = 0x88;
const OP_CHECKSIG = 0xac;
const OP_CHECKSIG_VERIFY = 0xad;
const OP_CSV = 0xb1;
const OP_SUB = 0x94;
const OP_DATA_32 = 0x20;

function walk(bytes) {
  const ops = [];
  let i = 0;
  while (i < bytes.length) {
    const op = bytes[i];
    let next = i + 1;
    let data = null;
    if (op >= 1 && op <= 75) {
      next = i + 1 + op;
      if (next > bytes.length) throw new Error('A data push runs past the end of the pool script.');
      data = bytes.slice(i + 1, next);
    } else if (op === 0x4c || op === 0x4d || op === 0x4e) {
      throw new Error('This pool script uses a long data push this reader does not accept.');
    }
    ops.push({ op, data });
    i = next;
  }
  return ops;
}

function scriptNumber(op) {
  if (op.op === 0x00) return 0;
  if (op.op >= 0x51 && op.op <= 0x60) return op.op - 0x50;
  if (!op.data) throw new Error('The pool script has a number this reader cannot decode.');
  let v = 0n;
  for (let i = op.data.length - 1; i >= 0; i -= 1) v = (v << 8n) | BigInt(op.data[i]);
  const n = Number(v);
  if (!Number.isSafeInteger(n) || n < 0) throw new Error('A number in the pool script is not usable.');
  return n;
}

function push32(op, label) {
  if (!op || op.op !== OP_DATA_32 || !op.data || op.data.length !== 32) {
    throw new Error(`The pool script is missing the 32-byte ${label}.`);
  }
  return bytesToHex(op.data);
}

/**
 * @param {string} redeemHex
 * @returns {{ winHash: string, loseHash: string, owner: string, feeKey: string, feeSompi: number, minSequence: number }}
 */
export function parseConditionalPool(redeemHex) {
  const ops = walk(hexToBytes(String(redeemHex || '').trim()));
  if (ops[0]?.op !== OP_IF || ops[1]?.op !== OP_BLAKE) {
    throw new Error('This is not a two-ticket pool script.');
  }
  const winHash = push32(ops[2], 'winning hash');
  if (ops[3]?.op !== OP_EQUAL_VERIFY) throw new Error('The winning hash is not checked.');
  const sub = ops.findIndex((op) => op.op === OP_SUB);
  if (sub < 1) throw new Error('The pool script does not name its baked fee.');
  const feeSompi = scriptNumber(ops[sub - 1]);
  const ownerAt = ops.findIndex((op) => op.op === OP_CHECKSIG_VERIFY);
  if (ownerAt < 1) throw new Error('The pool script has no owner signature check.');
  const owner = push32(ops[ownerAt - 1], 'owner key');
  const feeAt = ops.findIndex((op, i) => i > ownerAt && op.op === OP_CHECKSIG);
  if (feeAt < 1) throw new Error('The pool script has no fee-sink signature check.');
  const feeKey = push32(ops[feeAt - 1], 'fee-sink key');
  const secondBlake = ops.findIndex((op, i) => i > feeAt && op.op === OP_BLAKE);
  if (secondBlake < 0) throw new Error('The pool script has no concede hash.');
  const loseHash = push32(ops[secondBlake + 1], 'concede hash');
  const csv = ops.findIndex((op) => op.op === OP_CSV);
  if (csv < 1) throw new Error('The pool script has no aged refund.');
  const minSequence = scriptNumber(ops[csv - 1]);
  const refundOwner = push32(ops[csv + 1], 'refund owner');
  if (refundOwner !== owner) throw new Error('The refund key is not the ticket owner. This page will not guess which key.');
  if (feeSompi <= 0) throw new Error('The baked fee must be a positive number.');
  return { winHash, loseHash, owner, feeKey, feeSompi, minSequence };
}

function blake32(hex) {
  const raw = String(hex || '').trim().toLowerCase().replace(/^0x/, '');
  if (!/^[0-9a-f]+$/.test(raw) || raw.length < 2 || raw.length % 2 !== 0 || raw.length > 160) {
    throw new Error('The preimage must be 1 to 80 bytes of hex.');
  }
  return bytesToHex(blake2b(hexToBytes(raw), { dkLen: 32 }));
}

function ownerAddress(ownerHex) {
  return encodeKaspaAddress(hexToBytes(ownerHex));
}

/**
 * The two-input settlement. `role` is the arm THIS ticket takes.
 * claim: this ticket is the winner. concede: this ticket is the loser.
 */
export function poolSettlementPlan({ mine, other, preimageHex, role }) {
  if (role !== 'claim' && role !== 'concede') {
    throw new Error('A pool settlement is either claim or concede.');
  }
  const mineParsed = parseConditionalPool(mine.redeemHex);
  const otherParsed = parseConditionalPool(other.redeemHex);
  const winner = role === 'claim' ? { ...mine, parsed: mineParsed } : { ...other, parsed: otherParsed };
  const loser = role === 'claim' ? { ...other, parsed: otherParsed } : { ...mine, parsed: mineParsed };
  if (winner.parsed.winHash !== loser.parsed.loseHash || winner.parsed.loseHash !== loser.parsed.winHash) {
    throw new Error('These two tickets do not commit the same pair of outcome hashes.');
  }
  if (winner.parsed.feeSompi !== loser.parsed.feeSompi || winner.parsed.feeKey !== loser.parsed.feeKey) {
    throw new Error('These two tickets do not share one baked fee and one fee-sink key.');
  }
  const image = blake32(preimageHex);
  if (image !== winner.parsed.winHash) {
    throw new Error('That preimage does not open the winning ticket.');
  }
  const in0 = BigInt(winner.amountSompi);
  const in1 = BigInt(loser.amountSompi);
  const fee = BigInt(winner.parsed.feeSompi);
  const output = in0 + in1 - fee;
  if (output <= 0n) throw new Error('The two coins do not cover the baked fee.');
  const dest = ownerAddress(winner.parsed.owner);
  const spk = outputScriptForAddress(dest);
  const inputs = [winner, loser].map((ticket) => ({
    transactionId: String(ticket.txid).trim().toLowerCase(),
    index: Number(ticket.index),
    amountSompi: BigInt(ticket.amountSompi),
    redeemHex: ticket.redeemHex,
    sequence: 0n,
    sigOpCount: 4,
    prevSpkHex: expectedP2shScriptHex(hexToBytes(ticket.redeemHex)),
    role: ticket === winner ? 'claim' : 'concede',
    parsed: ticket.parsed,
  }));
  const sighash = (inputIndex) => calcTxSighashHex({
    version: 0,
    inputs: inputs.map((inp) => ({
      transactionId: inp.transactionId,
      index: inp.index,
      amountSompi: inp.amountSompi,
      sequence: 0,
      sigOpCount: 4,
      prevSpkVersion: 0,
      prevSpkHex: inp.prevSpkHex,
    })),
    outputs: [{ valueSompi: output, scriptVersion: spk.version, scriptHex: spk.scriptHex }],
    lockTime: 0,
    gas: 0,
    payloadHex: '',
    inputIndex,
  });
  return {
    dest,
    outputSompi: output,
    feeSompi: fee,
    preimageHex: String(preimageHex).trim().toLowerCase().replace(/^0x/, ''),
    owner: winner.parsed.owner,
    feeKey: winner.parsed.feeKey,
    inputs: inputs.map((inp, i) => ({ ...inp, sighash: sighash(i) })),
  };
}

export async function buildPoolTransaction(plan) {
  const k = await requireKaspaWasm();
  const { Transaction, payToScriptHashScript, payToAddressScript } = k;
  const inputs = plan.inputs.map((inp) => {
    const outpoint = { transactionId: inp.transactionId, index: inp.index >>> 0 };
    return {
      previousOutpoint: outpoint,
      signatureScript: new Uint8Array(0),
      sequence: 0n,
      sigOpCount: 4,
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
  return new Transaction({
    version: 0,
    inputs,
    outputs: [{ value: plan.outputSompi, scriptPublicKey: payToAddressScript(plan.dest) }],
    lockTime: 0n,
    subnetworkId: new Uint8Array(20),
    gas: 0n,
    payload: new Uint8Array(0),
  });
}

export function verifyPoolSig(sigHex, sighashHex, xonly) {
  const sig = String(sigHex || '').trim().toLowerCase().replace(/^0x/, '');
  if (!/^[0-9a-f]{128}$/.test(sig)) return false;
  try {
    return schnorr.verify(sig, sighashHex, xonly);
  } catch {
    return false;
  }
}
