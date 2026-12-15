// The one chess hop and the one pool settlement the local engine already
// accepted. Both records leave transactionId empty and submit false.
// The caller supplies any key. This module does not broadcast and does not
// mark chess as being on Kaspa.

import { schnorr } from '@noble/curves/secp256k1';
import { blake2b } from '@noble/hashes/blake2b';
import {
  redeemChess, signatureScript, moveWitness, p2shScriptHex,
} from './chessMachine.js';
import {
  encodeState, decodeState, applyLegalMove, parseCastling, PHASE,
} from './chessPacked.js';
import { calcTxSighashHex } from './redeemer/spendSighash.js';
import { compilePool } from './pool/script.js';
import { settleSignatureScriptHex } from './pool/spend.js';
import { CHESS_RAIL } from './covenantRails.js';

function bytesToHex(bytes) {
  let out = '';
  for (let i = 0; i < bytes.length; i += 1) out += bytes[i].toString(16).padStart(2, '0');
  return out;
}

function hexToBytes(hex) {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i += 1) out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

function p2pk(owner) {
  const out = new Uint8Array(34);
  out[0] = 0x20;
  out.set(owner, 1);
  out[33] = 0xac;
  return out;
}

/**
 * Unsigned opening ply e4. `white` is `{ secret, xonly }`. The outpoint bytes
 * are a local fixture supplied by the caller. They are not a transaction id.
 */
export function buildOpeningE4({ white, black, fee, stakeSompi = 100_000_000n, nowDaa = 571000020n, outpoint }) {
  const state = encodeState({
    turn: 'w',
    castling: parseCastling('KQkq'),
    phase: PHASE.LIVE,
    lastDaa: 571000000n,
    whiteLeft: 18000,
    blackLeft: 18000,
    whiteKey: white.xonly,
    blackKey: black.xonly,
    feeKey: fee.xonly,
    stakeSompi,
  });
  const applied = applyLegalMove(decodeState(state), 'e2e4', nowDaa);
  const current = redeemChess(state);
  const next = redeemChess(applied.state);
  const tail = signatureScript(current, moveWitness(applied.state));
  const amount = stakeSompi * 2n;
  const txid = outpoint instanceof Uint8Array ? outpoint : new Uint8Array(32).fill(0x11);
  return {
    san: applied.move.san,
    current,
    next,
    tail,
    amount,
    txid,
    spk: hexToBytes(p2shScriptHex(current)),
    nextSpk: hexToBytes(p2shScriptHex(next)),
    onKaspa: CHESS_RAIL.onKaspa,
    transactionId: '',
    submit: false,
  };
}

export function signVersion0Input({ secret, txid, index, amount, sequence = 0n, sigop, spk, outputs, lockTime = 0n }) {
  const sighashHex = calcTxSighashHex({
    version: 0,
    lockTime,
    payloadHex: '',
    inputIndex: 0,
    inputs: [{
      transactionId: bytesToHex(txid),
      index,
      amountSompi: amount,
      sequence,
      sigOpCount: sigop,
      prevSpkVersion: 0,
      prevSpkHex: bytesToHex(spk),
    }],
    outputs: outputs.map((row) => ({
      valueSompi: row.value,
      scriptVersion: 0,
      scriptHex: bytesToHex(row.spk),
    })),
  });
  const sig = schnorr.sign(hexToBytes(sighashHex), secret);
  return Uint8Array.from([0x41, ...sig, 0x01]);
}

/**
 * Pool settlement bytes for one secret. The secret stays with the caller.
 * submit is false. There is no transaction id.
 */
export function buildPoolSettlement({ positions, hA, hB, deadlineDaa, rates, feeKey, operatorKey, treasuryKey, secret, side }) {
  const built = compilePool({
    positions, hA, hB, deadlineDaa, rates, feeKey, operatorKey, treasuryKey,
  });
  const rows = built.outputs[side];
  const witness = hexToBytes(settleSignatureScriptHex(built.redeem, secret));
  return {
    built,
    outputs: rows.map((row) => ({ value: row.amount, spk: p2pk(row.key) })),
    witness,
    transactionId: '',
    submit: false,
    secretOnWire: false,
  };
}

export function hashSecret(secret) {
  return blake2b(secret, { dkLen: 32 });
}
