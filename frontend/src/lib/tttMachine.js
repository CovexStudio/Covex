// Tic-tac-toe machine. Redeem = push(state) || push(code) || code.
// LIVE hops CheckSig the side to mark. Join and house open hop without CheckSig.
// Claim is unsigned after the clock (or a packed win that zeros the loser clock).
// Winner takes 98% of the two seats. Two percent stays in the house P2SH.

import { blake2b } from '@noble/hashes/blake2b';
import { bytesToHex, hexToBytes, pushData } from './redeemer/covenantRedeemer.js';
import { encodeKaspaAddress, ADDRESS_VERSION } from './multiparty/kaspaAddress.js';
import {
  STATE_LEN, PHASE, FEE_BPS, CLOCK_DAA,
  decodeState, encodeState, feeSompi, winnerSompi, drawShareSompi,
  deadlineDaa, emptyKey, keyEq, startSeekingState, startHouseState,
  joinLiveState, seatHouseState, applyLegalMove, positionOutcome,
  toMoveKey, waitingKey, houseAfterClaim, liveAmount, seekingAmount,
} from './tttPacked.js';

const OP = {
  If: 0x63, Else: 0x67, EndIf: 0x68, Verify: 0x69, Drop2: 0x6d, Drop: 0x75, Dup: 0x76,
  Over: 0x78, Pick: 0x79, Roll: 0x7a, Swap: 0x7c, Cat: 0x7e, Substr: 0x7f, Size: 0x82,
  Equal: 0x87, EqualVerify: 0x88, And: 0x84, Add: 0x93, Sub: 0x94, Mul: 0x95, Div: 0x96,
  BoolOr: 0x9b, NumEqual: 0x9c, NumEqualVerify: 0x9d, ZeroNotEqual: 0x92,
  Blake2b: 0xaa, CheckSigVerify: 0xad,
  CheckLockTimeVerify: 0xb0, TxOutputCount: 0xb4, TxOutputAmount: 0xc2,
  TxOutputSpk: 0xc3, Bin2Num: 0xce, Nop: 0x61,
};

const blake = (bytes) => blake2b(bytes, { dkLen: 32 });
export const CODE_LEN = 768;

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

function pushNum(s, n) {
  const v = BigInt(n);
  if (v === 0n) { s.push(0x00); return; }
  if (v >= 1n && v <= 16n) { s.push(0x50 + Number(v)); return; }
  const bytes = [];
  let x = v;
  while (x > 0n) {
    bytes.push(Number(x & 0xffn));
    x >>= 8n;
  }
  if (bytes[bytes.length - 1] & 0x80) bytes.push(0);
  s.push(...pushData(Uint8Array.from(bytes)));
}

function pick(s, n) {
  pushNum(s, n);
  s.push(OP.Pick);
}

function roll(s, n) {
  pushNum(s, n);
  s.push(OP.Roll);
}

function emitSlice(s, pickDepth, begin, end) {
  pick(s, pickDepth);
  pushNum(s, begin);
  pushNum(s, end);
  s.push(OP.Substr);
}

function emitAllowCount(s, a, b) {
  s.push(OP.TxOutputCount);
  s.push(OP.Dup);
  pushNum(s, a);
  s.push(OP.NumEqual);
  s.push(OP.Swap);
  pushNum(s, b);
  s.push(OP.NumEqual);
  s.push(OP.BoolOr);
  s.push(OP.Verify);
}

function emitP2pkSpkFromKey(s, keyPick) {
  emitSlice(s, keyPick, 0, 32);
  s.push(...pushData(Uint8Array.from([0x00, 0x00, 0x20])));
  s.push(OP.Swap);
  s.push(OP.Cat);
  s.push(...pushData(Uint8Array.from([0xac])));
  s.push(OP.Cat);
}

function emitPhaseIs(s, statePick, phase) {
  emitSlice(s, statePick, 3, 4);
  s.push(OP.Bin2Num);
  pushNum(s, 0x0f);
  s.push(OP.And);
  pushNum(s, Number(phase) & 0x0f);
  s.push(OP.NumEqual);
}

function emitRake(s, statePick) {
  emitSlice(s, statePick, 88, 96);
  s.push(OP.Bin2Num);
}

function emitStake(s, statePick) {
  emitSlice(s, statePick, 80, 88);
  s.push(OP.Bin2Num);
}

function emitAmountLive(s, statePick) {
  emitStake(s, statePick);
  s.push(OP.Dup);
  s.push(OP.Add);
  emitRake(s, statePick + 1);
  s.push(OP.Add);
}

function emitAmountSeeking(s, statePick) {
  emitStake(s, statePick);
  emitRake(s, statePick + 1);
  s.push(OP.Add);
}

function emitToMoveRemaining(s, statePick) {
  emitSlice(s, statePick, 3, 4);
  s.push(OP.Bin2Num);
  pushNum(s, 0x10);
  s.push(OP.And);
  s.push(OP.If);
  emitSlice(s, statePick, 12, 16);
  s.push(OP.Else);
  emitSlice(s, statePick, 8, 12);
  s.push(OP.EndIf);
  s.push(OP.Bin2Num);
}

function emitCheckSigToMove(s) {
  emitSlice(s, 2, 3, 4);
  s.push(OP.Bin2Num);
  pushNum(s, 0x10);
  s.push(OP.And);
  s.push(OP.If);
  emitSlice(s, 2, 48, 80);
  s.push(OP.Else);
  emitSlice(s, 2, 16, 48);
  s.push(OP.EndIf);
  s.push(OP.CheckSigVerify);
}

function emitHopToNewState(s, newStatePick, codePick, amountPickReady) {
  if (!amountPickReady) {
    pushNum(s, 0);
    s.push(OP.TxOutputAmount);
    s.push(OP.NumEqualVerify);
  }
  emitAllowCount(s, 1, 2);
  pick(s, newStatePick);
  s.push(OP.Size);
  pushNum(s, STATE_LEN);
  s.push(OP.NumEqualVerify);
  s.push(OP.Drop);
  s.push(...pushData(Uint8Array.from([0x4c, STATE_LEN])));
  pick(s, newStatePick + 1);
  s.push(OP.Cat);
  s.push(...pushData(Uint8Array.from([0x4d, CODE_LEN & 0xff, (CODE_LEN >> 8) & 0xff])));
  s.push(OP.Cat);
  pick(s, codePick + 1);
  s.push(OP.Cat);
  pick(s, codePick + 1);
  s.push(OP.Cat);
  s.push(OP.Blake2b);
  s.push(...pushData(Uint8Array.from([0x00, 0x00, 0xaa, 0x20])));
  s.push(OP.Swap);
  s.push(OP.Cat);
  s.push(...pushData(Uint8Array.from([0x87])));
  s.push(OP.Cat);
  pushNum(s, 0);
  s.push(OP.TxOutputSpk);
  s.push(OP.EqualVerify);
  s.push(OP.Drop2);
  s.push(OP.Drop);
  pushNum(s, 1);
}

function emitHopAmountThenWrap(s, amountFromState) {
  amountFromState(s, 1);
  pushNum(s, 0);
  s.push(OP.TxOutputAmount);
  s.push(OP.NumEqualVerify);
  emitHopToNewState(s, 2, 0, true);
}

function emitHousePayout(s) {
  emitStake(s, 1);
  s.push(OP.Dup);
  s.push(OP.Add);
  s.push(OP.Dup);
  pushNum(s, FEE_BPS);
  s.push(OP.Mul);
  pushNum(s, 10000);
  s.push(OP.Div);
  s.push(OP.Swap);
  s.push(OP.Over);
  s.push(OP.Sub);
  s.push(OP.Swap);
  emitAllowCount(s, 2, 3);
  s.push(OP.Swap);
  pushNum(s, 0);
  s.push(OP.TxOutputAmount);
  s.push(OP.NumEqualVerify);
  emitSlice(s, 3, 3, 4);
  s.push(OP.Bin2Num);
  pushNum(s, 0x10);
  s.push(OP.And);
  s.push(OP.If);
  emitSlice(s, 3, 16, 48);
  s.push(OP.Else);
  emitSlice(s, 3, 48, 80);
  s.push(OP.EndIf);
  emitP2pkSpkFromKey(s, 0);
  pushNum(s, 0);
  s.push(OP.TxOutputSpk);
  s.push(OP.EqualVerify);
  emitRake(s, 4);
  s.push(OP.Add);
  pushNum(s, 1);
  s.push(OP.TxOutputAmount);
  s.push(OP.NumEqualVerify);
  pick(s, 3);
  s.push(OP.Size);
  pushNum(s, STATE_LEN);
  s.push(OP.NumEqualVerify);
  s.push(OP.Drop);
  s.push(...pushData(Uint8Array.from([0x4c, STATE_LEN])));
  pick(s, 4);
  s.push(OP.Cat);
  s.push(...pushData(Uint8Array.from([0x4d, CODE_LEN & 0xff, (CODE_LEN >> 8) & 0xff])));
  s.push(OP.Cat);
  pick(s, 2);
  s.push(OP.Cat);
  pick(s, 2);
  s.push(OP.Cat);
  s.push(OP.Blake2b);
  s.push(...pushData(Uint8Array.from([0x00, 0x00, 0xaa, 0x20])));
  s.push(OP.Swap);
  s.push(OP.Cat);
  s.push(...pushData(Uint8Array.from([0x87])));
  s.push(OP.Cat);
  pushNum(s, 1);
  s.push(OP.TxOutputSpk);
  s.push(OP.EqualVerify);
  s.push(OP.Drop2);
  s.push(OP.Drop2);
  pushNum(s, 1);
}

function emitCode() {
  const s = [];
  roll(s, 2);
  s.push(OP.If);
  emitPhaseIs(s, 1, PHASE.HOUSE);
  s.push(OP.If);
  emitHopAmountThenWrap(s, emitAmountSeeking);
  s.push(OP.Else);
  emitPhaseIs(s, 1, PHASE.SEEKING);
  s.push(OP.If);
  emitHopAmountThenWrap(s, emitAmountLive);
  s.push(OP.Else);
  emitPhaseIs(s, 1, PHASE.LIVE);
  s.push(OP.Verify);
  emitToMoveRemaining(s, 1);
  s.push(OP.ZeroNotEqual);
  s.push(OP.Verify);
  roll(s, 3);
  emitCheckSigToMove(s);
  emitHopAmountThenWrap(s, emitAmountLive);
  s.push(OP.EndIf);
  s.push(OP.EndIf);
  s.push(OP.Else);
  emitToMoveRemaining(s, 1);
  emitSlice(s, 3, 4, 8);
  s.push(OP.Bin2Num);
  s.push(OP.Add);
  s.push(OP.CheckLockTimeVerify);
  emitHousePayout(s);
  s.push(OP.EndIf);

  if (s.length > CODE_LEN) throw new Error(`ttt code ${s.length} exceeds ${CODE_LEN}`);
  while (s.length < CODE_LEN) s.push(OP.Nop);
  return Uint8Array.from(s);
}

const TTT_CODE = emitCode();

export function p2shScriptHex(redeem) {
  return `aa20${bytesToHex(blake(redeem))}87`;
}

export function p2shAddress(redeem) {
  return encodeKaspaAddress(blake(redeem), { version: ADDRESS_VERSION.SCRIPT_HASH });
}

function readPush(bytes, i) {
  if (i >= bytes.length) return null;
  const op = bytes[i];
  if (op > 0 && op <= 75) {
    const end = i + 1 + op;
    if (end > bytes.length) return null;
    return { at: end, data: bytes.slice(i + 1, end) };
  }
  if (op === 0x4c) {
    const n = bytes[i + 1];
    const end = i + 2 + n;
    if (end > bytes.length) return null;
    return { at: end, data: bytes.slice(i + 2, end) };
  }
  if (op === 0x4d) {
    const n = bytes[i + 1] | (bytes[i + 2] << 8);
    const end = i + 3 + n;
    if (end > bytes.length) return null;
    return { at: end, data: bytes.slice(i + 3, end) };
  }
  return null;
}

export function redeemTtt(stateBytes) {
  const state = stateBytes instanceof Uint8Array ? stateBytes : hexToBytes(stateBytes);
  if (state.length !== STATE_LEN) throw new Error('ttt state must be 96 bytes');
  return concat(pushData(state), pushData(TTT_CODE), TTT_CODE);
}

export function decodeTttRedeem(redeem) {
  const bytes = redeem instanceof Uint8Array ? redeem : hexToBytes(redeem);
  const first = readPush(bytes, 0);
  if (!first || first.data.length !== STATE_LEN) throw new Error('not a tic-tac-toe machine redeem');
  return { state: decodeState(first.data), stateBytes: first.data, redeem: bytes, body: bytes.slice(first.at) };
}

export function signatureScript(redeem, witnessItems) {
  const parts = (witnessItems || []).map((item) => pushData(item instanceof Uint8Array ? item : Uint8Array.from(item)));
  parts.push(pushData(redeem instanceof Uint8Array ? redeem : hexToBytes(redeem)));
  return concat(...parts);
}

export function hopWitness(nextState) { return [nextState, Uint8Array.from([1])]; }
export function claimWitness(nextHouseState) { return [nextHouseState, Uint8Array.from([0])]; }

export function redeemSeeking(opts) {
  const state = startSeekingState(opts);
  const redeem = redeemTtt(state);
  return { state, redeem, address: p2shAddress(redeem), scriptHex: p2shScriptHex(redeem) };
}

export function redeemJoined(stateBytes, oKey, nowDaa) {
  const next = joinLiveState(decodeState(stateBytes), oKey, nowDaa);
  const redeem = redeemTtt(next);
  return { state: next, redeem, address: p2shAddress(redeem), scriptHex: p2shScriptHex(redeem) };
}

export function redeemSeated(stateBytes, xKey, nowDaa) {
  const next = seatHouseState(decodeState(stateBytes), xKey, nowDaa);
  const redeem = redeemTtt(next);
  return { state: next, redeem, address: p2shAddress(redeem), scriptHex: p2shScriptHex(redeem) };
}

export function redeemAfterMove(stateBytes, cell, nowDaa) {
  const applied = applyLegalMove(decodeState(stateBytes), cell, nowDaa);
  const redeem = redeemTtt(applied.state);
  return { redeem, applied, address: p2shAddress(redeem), scriptHex: p2shScriptHex(redeem) };
}

export function redeemHouseAfterClaim(stateBytes, nowDaa) {
  const next = houseAfterClaim(decodeState(stateBytes), nowDaa);
  const redeem = redeemTtt(next);
  return { state: next, redeem, address: p2shAddress(redeem), scriptHex: p2shScriptHex(redeem) };
}

export const TTT_CODE_BYTES = TTT_CODE;

export {
  STATE_LEN, PHASE, CLOCK_DAA, FEE_BPS,
  decodeState, encodeState, feeSompi, winnerSompi, drawShareSompi,
  deadlineDaa, emptyKey, keyEq, startSeekingState, startHouseState,
  joinLiveState, seatHouseState, applyLegalMove, positionOutcome,
  toMoveKey, waitingKey, houseAfterClaim, liveAmount, seekingAmount,
};
