// Kaspa chess machine. Redeem = push(state) || push(code) || code, like the raffle
// hop: the code is identical every coin so join can bind a live lock whose keys
// are not known at seeking. FIDE ply is packed by chessPacked.applyLegalMove.
// Payout is 98/2 to the waiting key and the treasury. LIVE hops CheckSig the side to move.

import { blake2b } from '@noble/hashes/blake2b';
import { bytesToHex, hexToBytes, pushData } from './redeemer/covenantRedeemer.js';
import { encodeKaspaAddress, ADDRESS_VERSION, schnorrXonlyHexFromAddress } from './multiparty/kaspaAddress.js';
import { MAINNET_TREASURY_P2PK_ADDRESS } from '../config/treasury.js';
import {
  STATE_LEN, BRANCH, PHASE, CLOCK_DAA, FEE_BPS,
  decodeState, encodeState, feeSompi, winnerSompi, drawShareSompi,
  deadlineDaa, emptyKey, keyEq, startSeekingState, joinState, joinLiveState,
  pendingJoinState, revealLiveState, colorCommit, colorBit,
  applyLegalMove, positionOutcome, flagOutcome, toMoveKey, waitingKey,
} from './chessPacked.js';

const OP = {
  If: 0x63, Else: 0x67, EndIf: 0x68, Verify: 0x69, Drop2: 0x6d, Drop: 0x75, Dup: 0x76,
  Over: 0x78, Pick: 0x79, Roll: 0x7a, Swap: 0x7c, Cat: 0x7e, Substr: 0x7f, Size: 0x82,
  Equal: 0x87, EqualVerify: 0x88, And: 0x84, Add: 0x93, Sub: 0x94, Mul: 0x95, Div: 0x96,
  BoolOr: 0x9b, NumEqual: 0x9c, NumEqualVerify: 0x9d, ZeroNotEqual: 0x92,
  Blake2b: 0xaa, CheckSig: 0xac, CheckSigVerify: 0xad,
  CheckLockTimeVerify: 0xb0, TxOutputCount: 0xb4, TxOutputAmount: 0xc2,
  TxOutputSpk: 0xc3, Bin2Num: 0xce, Nop: 0x61,
};

const blake = (bytes) => blake2b(bytes, { dkLen: 32 });
const CODE_LEN = 1024;
const TREASURY_XONLY = hexToBytes(schnorrXonlyHexFromAddress(MAINNET_TREASURY_P2PK_ADDRESS));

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
  if (v === 0n) {
    s.push(0x00);
    return;
  }
  if (v >= 1n && v <= 16n) {
    s.push(0x50 + Number(v));
    return;
  }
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

function emitEqualSlices(s, pickA, beginA, pickB, beginB, len) {
  emitSlice(s, pickA, beginA, beginA + len);
  emitSlice(s, pickB + 1, beginB, beginB + len);
  s.push(OP.EqualVerify);
}

function emitByteEq(s, pickDepth, offset, value) {
  emitSlice(s, pickDepth, offset, offset + 1);
  s.push(...pushData(Uint8Array.from([value])));
  s.push(OP.EqualVerify);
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
  // OpAnd requires equal lengths. 0xf0 as a script number is two bytes
  // because its high bit is the sign. The phase nibble is one raw byte.
  emitSlice(s, statePick, 33, 34);
  s.push(...pushData(Uint8Array.from([0xf0])));
  s.push(OP.And);
  s.push(OP.Bin2Num);
  pushNum(s, (Number(phase) & 0x03) << 4);
  s.push(OP.NumEqual);
}

function emitToMoveRemaining(s, statePick) {
  emitSlice(s, statePick, 32, 33);
  s.push(...pushData(Uint8Array.from([0])));
  s.push(OP.Equal);
  s.push(OP.If);
  emitSlice(s, statePick, 46, 50);
  s.push(OP.Else);
  emitSlice(s, statePick, 50, 54);
  s.push(OP.EndIf);
  s.push(OP.Bin2Num);
}

function emitCheckSigToMove(s) {
  emitSlice(s, 2, 32, 33);
  s.push(...pushData(Uint8Array.from([0])));
  s.push(OP.Equal);
  s.push(OP.If);
  emitSlice(s, 2, 54, 86);
  s.push(OP.Else);
  emitSlice(s, 2, 86, 118);
  s.push(OP.EndIf);
  s.push(OP.CheckSigVerify);
}

function emitHopBody(s) {
  emitStakeTwice(s, 1);
  emitHopToNewState(s, 2, 0);
}

function emitHopToNewState(s, newStatePick, codePick) {
  pushNum(s, 0);
  s.push(OP.TxOutputAmount);
  s.push(OP.NumEqualVerify);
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

function emitPayoutFromKeys(s, winPick, feePick, stakePick) {
  emitSlice(s, stakePick, 150, 154);
  s.push(OP.Bin2Num);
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
  emitP2pkSpkFromKey(s, winPick + 1);
  pushNum(s, 0);
  s.push(OP.TxOutputSpk);
  s.push(OP.EqualVerify);
  pushNum(s, 1);
  s.push(OP.TxOutputAmount);
  s.push(OP.NumEqualVerify);
  emitP2pkSpkFromKey(s, feePick);
  pushNum(s, 1);
  s.push(OP.TxOutputSpk);
  s.push(OP.EqualVerify);
  s.push(OP.Drop2);
  s.push(OP.Drop2);
  pushNum(s, 1);
}

function emitStakeTwice(s, statePick) {
  emitSlice(s, statePick, 150, 154);
  s.push(OP.Bin2Num);
  s.push(OP.Dup);
  s.push(OP.Add);
}

function emitCode() {
  const s = [];
  roll(s, 2);
  s.push(OP.If);
  // Hop. Seeking join has no seated opponent key, so it hops without CheckSig.
  // LIVE hops CheckSig the side to move and refuse a hop after that clock hits 0,
  // so a mated or flagged seat cannot rewrite the coin. COLOR reveal CheckSigs the host.
  emitPhaseIs(s, 1, PHASE.SEEKING);
  s.push(OP.If);
  emitHopBody(s);
  s.push(OP.Else);
  emitPhaseIs(s, 1, PHASE.LIVE);
  s.push(OP.If);
  emitToMoveRemaining(s, 1);
  s.push(OP.ZeroNotEqual);
  s.push(OP.Verify);
  roll(s, 3);
  emitCheckSigToMove(s);
  emitHopBody(s);
  s.push(OP.Else);
  emitPhaseIs(s, 1, PHASE.COLOR);
  s.push(OP.Verify);
  roll(s, 3);
  emitSlice(s, 2, 54, 86);
  s.push(OP.CheckSigVerify);
  emitHopBody(s);
  s.push(OP.EndIf);
  s.push(OP.EndIf);
  s.push(OP.Else);
  emitSlice(s, 1, 32, 33);
  s.push(...pushData(Uint8Array.from([0x00])));
  s.push(OP.Equal);
  s.push(OP.If);
  emitSlice(s, 1, 46, 50);
  s.push(OP.Else);
  emitSlice(s, 1, 50, 54);
  s.push(OP.EndIf);
  s.push(OP.Bin2Num);
  emitSlice(s, 2, 38, 42);
  s.push(OP.Bin2Num);
  s.push(OP.Add);
  s.push(OP.CheckLockTimeVerify);
  emitSlice(s, 1, 32, 33);
  s.push(...pushData(Uint8Array.from([0x00])));
  s.push(OP.Equal);
  s.push(OP.If);
  emitSlice(s, 1, 86, 118);
  s.push(OP.Else);
  emitSlice(s, 1, 54, 86);
  s.push(OP.EndIf);
  emitSlice(s, 2, 118, 150);
  emitPayoutFromKeys(s, 1, 0, 3);
  s.push(OP.EndIf);

  if (s.length > CODE_LEN) throw new Error(`chess code ${s.length} exceeds ${CODE_LEN}`);
  while (s.length < CODE_LEN) s.push(OP.Nop);
  return Uint8Array.from(s);
}

const CHESS_CODE = emitCode();

export function p2shScriptHex(redeem) {
  return `aa20${bytesToHex(blake(redeem))}87`;
}

export function hopSpkWrap(redeem) {
  const hash = blake(redeem instanceof Uint8Array ? redeem : hexToBytes(redeem));
  return concat(Uint8Array.from([0x00, 0x00, 0xaa, 0x20]), hash, Uint8Array.from([0x87]));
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

export function redeemChess(stateBytes) {
  const state = stateBytes instanceof Uint8Array ? stateBytes : hexToBytes(stateBytes);
  if (state.length !== STATE_LEN) throw new Error('chess state must be 160 bytes');
  return concat(pushData(state), pushData(CHESS_CODE), CHESS_CODE);
}

export function decodeChessRedeem(redeem) {
  const bytes = redeem instanceof Uint8Array ? redeem : hexToBytes(redeem);
  const first = readPush(bytes, 0);
  if (!first || first.data.length !== STATE_LEN) throw new Error('not a chess machine redeem');
  return { state: decodeState(first.data), stateBytes: first.data, redeem: bytes, body: bytes.slice(first.at) };
}

export function signatureScript(redeem, witnessItems) {
  const parts = (witnessItems || []).map((item) => pushData(item instanceof Uint8Array ? item : Uint8Array.from(item)));
  parts.push(pushData(redeem instanceof Uint8Array ? redeem : hexToBytes(redeem)));
  return concat(...parts);
}

function flagBytes(takenIndex) {
  if (takenIndex < 0) return [0, 1, 2, 3, 4, 5].map(() => Uint8Array.from([0]));
  return [Uint8Array.from([1]), ...Array.from({ length: takenIndex }, () => Uint8Array.from([0]))];
}

export function branchWitness(branch, extra = []) {
  const index = branch === BRANCH.TIMEOUT ? 0
    : branch === BRANCH.RESIGN ? 1
      : branch === BRANCH.DRAW ? 2
        : branch === BRANCH.JOIN ? 3
          : branch === BRANCH.REVEAL ? 4
            : branch === BRANCH.REFUND ? 5
              : -1;
  return [...extra, ...flagBytes(index)];
}

// LIVE and COLOR hops prepend a 65-byte CheckSig (wallet restTransaction). Seeking join does not.
export function moveWitness(nextState) { return [nextState, Uint8Array.from([1])]; }
export function resignWitness() { return [Uint8Array.from([0])]; }
export function drawWitness() { return [Uint8Array.from([0])]; }
export function timeoutWitness() { return [Uint8Array.from([0])]; }
export function joinWitness(pendingState) { return [pendingState, Uint8Array.from([1])]; }
export function revealWitness(liveState) { return [liveState, Uint8Array.from([1])]; }
export function refundWitness() { return [Uint8Array.from([0])]; }

export function redeemAfterMove(stateBytes, uci, nowDaa) {
  const state = decodeState(stateBytes);
  const applied = applyLegalMove(state, uci, nowDaa);
  const redeem = redeemChess(applied.state);
  return { redeem, applied, address: p2shAddress(redeem), scriptHex: p2shScriptHex(redeem) };
}

export function redeemSeeking(opts) {
  const state = startSeekingState({
    ...opts,
    feeKey: opts.feeKey || TREASURY_XONLY,
    colorCommit: opts.colorCommit,
  });
  const redeem = redeemChess(state);
  return { state, redeem, address: p2shAddress(redeem), scriptHex: p2shScriptHex(redeem) };
}

export function redeemJoined(stateBytes, joinerKey, nonce, nowDaa) {
  const next = pendingJoinState(decodeState(stateBytes), joinerKey, nonce, nowDaa);
  const redeem = redeemChess(next);
  return { state: next, redeem, address: p2shAddress(redeem), scriptHex: p2shScriptHex(redeem) };
}

export function redeemRevealed(pendingBytes, secret, nowDaa, treasuryKey = TREASURY_XONLY) {
  const next = revealLiveState(decodeState(pendingBytes), secret, nowDaa, treasuryKey);
  const redeem = redeemChess(next);
  return { state: next, redeem, address: p2shAddress(redeem), scriptHex: p2shScriptHex(redeem), bit: colorBit(secret, decodeState(pendingBytes).board) };
}

export function redeemSize(redeem) {
  return (redeem instanceof Uint8Array ? redeem : hexToBytes(redeem)).length;
}

export const CHESS_FEE_KEY = TREASURY_XONLY;
export { CHESS_CODE, CODE_LEN };

export {
  STATE_LEN, BRANCH, PHASE, CLOCK_DAA, FEE_BPS,
  decodeState, encodeState, feeSompi, winnerSompi, drawShareSompi,
  deadlineDaa, emptyKey, keyEq, startSeekingState, joinState, joinLiveState,
  pendingJoinState, revealLiveState, colorCommit, colorBit,
  applyLegalMove, positionOutcome, flagOutcome, toMoveKey, waitingKey,
};
