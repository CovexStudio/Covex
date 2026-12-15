// Local engine proof for one chess hop and one two-pool settlement.
// Nothing is broadcast. The witness hex is the bytes the engine accepted.

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { blake2b } from '@noble/hashes/blake2b';
import { schnorr } from '@noble/curves/secp256k1';
import {
  redeemChess, signatureScript, moveWitness, p2shAddress, p2shScriptHex, hopSpkWrap,
  timeoutWitness, resignWitness, drawWitness, refundWitness,
  winnerSompi, feeSompi, drawShareSompi, deadlineDaa, waitingKey,
} from '/home/kasparov/work/covex-studio/frontend/src/lib/chessMachine.js';
import {
  encodeState, decodeState, applyLegalMove, PHASE, parseCastling,
} from '/home/kasparov/work/covex-studio/frontend/src/lib/chessPacked.js';
import { calcTxSighashHex } from '/home/kasparov/work/covex-studio/frontend/src/lib/redeemer/spendSighash.js';
import { compilePool, settleSompi, xonlyFromSecret, MAX_POSITIONS } from '/home/kasparov/work/covex-studio/frontend/src/lib/pool/script.js';
import { settleSignatureScriptHex } from '/home/kasparov/work/covex-studio/frontend/src/lib/pool/spend.js';

const ENGINE = '/home/kasparov/work/covex-studio/backend/toccata-engine/target/release/toccata-exec';
const SILVERC = '/home/kasparov/.local/bin/silverc';
const KAS = 100_000_000n;
const hex = (bytes) => Buffer.from(bytes).toString('hex');
const unhex = (text) => Uint8Array.from(Buffer.from(text, 'hex'));

function pushU16(out, n) { out.push(n & 0xff, (n >> 8) & 0xff); }
function pushU32(out, n) {
  const v = n >>> 0;
  out.push(v & 0xff, (v >> 8) & 0xff, (v >> 16) & 0xff, (v >> 24) & 0xff);
}
function pushU64(out, n) {
  let v = BigInt(n);
  for (let i = 0; i < 8; i += 1) {
    out.push(Number(v & 0xffn));
    v >>= 8n;
  }
}

function replayBlob({ version = 0, lockTime = 0n, payload = new Uint8Array(), inputs, outputs, executeIndex = 0 }) {
  const out = [];
  pushU16(out, version);
  pushU64(out, lockTime);
  pushU32(out, payload.length);
  out.push(...payload);
  pushU16(out, inputs.length);
  for (const inp of inputs) {
    out.push(...inp.txid);
    pushU32(out, inp.index);
    pushU64(out, inp.sequence ?? 0n);
    out.push(inp.sigop & 0xff);
    pushU32(out, inp.sigScript.length);
    out.push(...inp.sigScript);
    pushU64(out, inp.amount);
    pushU16(out, inp.spkVersion ?? 0);
    pushU32(out, inp.spk.length);
    out.push(...inp.spk);
    pushU64(out, inp.daa ?? 0n);
    out.push(inp.coinbase ? 1 : 0);
  }
  pushU16(out, outputs.length);
  for (const row of outputs) {
    pushU64(out, row.value);
    pushU16(out, row.spkVersion ?? 0);
    pushU32(out, row.spk.length);
    out.push(...row.spk);
  }
  pushU16(out, executeIndex);
  return Uint8Array.from(out);
}

function runReplay(blob) {
  try {
    execFileSync(ENGINE, ['replay', hex(blob)], { stdio: ['ignore', 'pipe', 'pipe'] });
    return { ok: true, error: '' };
  } catch (error) {
    const stderr = error.stderr ? error.stderr.toString() : '';
    const stdout = error.stdout ? error.stdout.toString() : '';
    return { ok: false, error: (stderr || stdout || error.message).trim() };
  }
}

function key(fill) {
  const raw = new Uint8Array(32);
  raw[31] = fill;
  return { secret: raw, xonly: schnorr.getPublicKey(raw) };
}

function compileChess() {
  const source = readFileSync('/home/kasparov/work/covex-studio/covenant/chess/ChessMatch.sil', 'utf8');
  if (source.includes('tx.daa >= lastDaa + whiteLeft ||')) {
    throw new Error('old timeout line is still in ChessMatch.sil');
  }
  const pin = createHash('sha256').update(readFileSync(SILVERC)).digest('hex');
  if (pin !== '1548bbdd442ae3bc0c554dcc224384c738ae0fa40fe679b09bd5ac443fa65a2f') {
    throw new Error(`silverc pin mismatch ${pin}`);
  }
  const dir = '/tmp/covex-chess-compile';
  execFileSync('mkdir', ['-p', dir]);
  writeFileSync(`${dir}/ChessMatch.sil`, source);
  const bytes = { kind: 'bytes', value: Array(32).fill(17), data: Array(32).fill(17) };
  const int = (value) => ({ kind: 'int', value, data: value });
  writeFileSync(`${dir}/ctor.json`, JSON.stringify([
    bytes, bytes, bytes, int(1000), int(1), int(18000), int(18000),
  ]));
  execFileSync(SILVERC, [`${dir}/ChessMatch.sil`, '--constructor-args', `${dir}/ctor.json`, '-o', `${dir}/out.json`], { stdio: 'pipe' });
  const out = JSON.parse(readFileSync(`${dir}/out.json`, 'utf8'));
  const contract = out.contracts?.ChessMatch || {};
  const redeem = contract.compiled?.bytecode || [];
  const entries = contract.entries || {};
  return { source, pin, out, redeem, entries, keys: Object.keys(out) };
}

function opcodeList(redeemHex) {
  const atlas = JSON.parse(readFileSync('/home/kasparov/work/covex-studio/frontend/src/generated/covenant-atlas.json', 'utf8'));
  const names = new Map(atlas.opcodes.table.map((row) => [row.byte, row.name]));
  const bytes = unhex(redeemHex);
  const ops = [];
  let i = 0;
  while (i < bytes.length) {
    const op = bytes[i];
    const name = names.get(op) || `byte_${op.toString(16)}`;
    if (op >= 1 && op <= 0x4b) {
      ops.push(`${name}:${hex(bytes.slice(i + 1, i + 1 + op))}`);
      i += 1 + op;
    } else if (op === 0x4c) {
      const n = bytes[i + 1];
      ops.push(`OpPushData1:${n}`);
      i += 2 + n;
    } else if (op === 0x4d) {
      const n = bytes[i + 1] | (bytes[i + 2] << 8);
      ops.push(`OpPushData2:${n}`);
      i += 3 + n;
    } else if (op === 0x4e) {
      const n = bytes[i + 1] | (bytes[i + 2] << 8) | (bytes[i + 3] << 16) | (bytes[i + 4] << 24);
      ops.push(`OpPushData4:${n}`);
      i += 5 + n;
    } else {
      ops.push(name);
      i += 1;
    }
  }
  return ops;
}

function signHop({ inputs, outputs, inputIndex, secret, sigop, lockTime = 0n }) {
  const sighashHex = calcTxSighashHex({
    version: 0,
    lockTime,
    payloadHex: '',
    inputIndex,
    inputs: inputs.map((inp) => ({
      transactionId: hex(inp.txid),
      index: inp.index,
      amountSompi: inp.amount,
      sequence: inp.sequence ?? 0n,
      sigOpCount: sigop,
      prevSpkVersion: 0,
      prevSpkHex: hex(inp.spk),
    })),
    outputs: outputs.map((row) => ({
      valueSompi: row.value,
      scriptVersion: 0,
      scriptHex: hex(row.spk),
    })),
  });
  const sig = schnorr.sign(sighashHex, secret);
  if (!schnorr.verify(sig, sighashHex, schnorr.getPublicKey(secret))) throw new Error('local schnorr verify failed');
  return { sighashHex, sig65: Uint8Array.from([0x41, ...sig, 0x01]) };
}

function chessHop() {
  const white = key(7);
  const black = key(8);
  const fee = key(9);
  const stake = 100_000_000n;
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
    stakeSompi: stake,
  });
  let illegal = '';
  try {
    applyLegalMove(decodeState(state), 'e2e5', 571000020n);
    illegal = 'accepted';
  } catch (error) {
    illegal = error.message;
  }
  const applied = applyLegalMove(decodeState(state), 'e2e4', 571000020n);
  const current = redeemChess(state);
  const next = redeemChess(applied.state);
  const nextAddress = p2shAddress(next);
  const nextScript = unhex(p2shScriptHex(next));
  const amount = stake * 2n;
  const txid = new Uint8Array(32).fill(0x11);
  const spk = unhex(p2shScriptHex(current));
  const witnessTail = signatureScript(current, moveWitness(applied.state));

  function attempt(sigop, { signer = white.secret, outValue = amount, witnessState = applied.state, outScript = nextScript } = {}) {
    const tail = signatureScript(current, moveWitness(witnessState));
    const shapedInputs = [{
      txid, index: 0, amount, sequence: 0n, sigop, sigScript: new Uint8Array(), spk, daa: 571000000n,
    }];
    const shapedOutputs = [{ value: outValue, spk: outScript }];
    const signed = signHop({
      inputs: shapedInputs,
      outputs: shapedOutputs,
      inputIndex: 0,
      secret: signer,
      sigop,
    });
    const sigScript = Uint8Array.from([...signed.sig65, ...tail]);
    const blob = replayBlob({
      inputs: [{ ...shapedInputs[0], sigScript }],
      outputs: shapedOutputs,
    });
    return { ...runReplay(blob), sigop, witnessHex: hex(sigScript), sighash: signed.sighashHex, tailLen: tail.length };
  }

  let legal = attempt(1);
  if (!legal.ok && /ExceededCommittedScriptUnits|script unit/i.test(legal.error)) legal = { ...attempt(2), bumped: true };
  const badBoard = attempt(legal.sigop, { witnessState: (() => { const b = new Uint8Array(applied.state); b[0] ^= 0x01; return b; })() });
  const wrongSide = attempt(legal.sigop, { signer: black.secret });
  const wrongAmount = attempt(legal.sigop, { outValue: amount - 1n });
  return {
    illegal,
    san: applied.move.san,
    nextAddress,
    nextScript: hex(nextScript),
    redeemLen: current.length,
    wrapMatches: hex(hopSpkWrap(next)) === `0000${hex(nextScript)}`,
    legal,
    badBoard: { ok: badBoard.ok, error: badBoard.error },
    wrongSide: { ok: wrongSide.ok, error: wrongSide.error },
    wrongAmount: { ok: wrongAmount.ok, error: wrongAmount.error },
    witnessSha: legal.ok ? createHash('sha256').update(unhex(legal.witnessHex)).digest('hex') : '',
  };
}

function p2pkScript(xonly) {
  const out = new Uint8Array(34);
  out[0] = 0x20;
  out.set(xonly, 1);
  out[33] = 0xac;
  return out;
}

function poolProof() {
  const owners = [1, 2, 3].map((n) => key(n));
  const fee = key(10);
  const operator = key(11);
  const treasury = key(12);
  const secretA = new Uint8Array(32).fill(9);
  const secretB = new Uint8Array(32).fill(8);
  const positions = [
    { owner: owners[0].xonly, side: 0, stake: 100n * KAS, extra: 0n },
    { owner: owners[1].xonly, side: 1, stake: 50n * KAS, extra: 50n * KAS },
    { owner: owners[2].xonly, side: 1, stake: 100n * KAS, extra: 0n },
  ];
  const rates = { feeBps: 200, cushionBps: 5000, operatorBps: 2500, treasuryBps: 2500 };
  const won = settleSompi(positions, 1, rates);
  const lost = settleSompi(positions, 0, rates);
  const nine = positions.concat(Array.from({ length: 6 }, (_, i) => ({
    owner: key(20 + i).xonly, side: i % 2, stake: 10n * KAS, extra: 0n,
  })));
  let ninth = '';
  try { settleSompi(nine, 0, rates); ninth = 'accepted'; } catch (error) { ninth = error.message; }
  let immediate = '';
  try {
    compilePool({
      positions, hA: blake2b(secretA, { dkLen: 32 }), hB: blake2b(secretB, { dkLen: 32 }),
      deadlineDaa: 9000000000n, rates, feeKey: fee.xonly, operatorKey: operator.xonly, treasuryKey: treasury.xonly,
    });
    immediate = 'accepted';
  } catch (error) { immediate = error.message; }
  const built = compilePool({
    positions,
    hA: blake2b(secretA, { dkLen: 32 }),
    hB: blake2b(secretB, { dkLen: 32 }),
    deadlineDaa: 474_000_000n,
    rates,
    feeKey: fee.xonly,
    operatorKey: operator.xonly,
    treasuryKey: treasury.xonly,
  });
  const lock = unhex(p2shScriptHexFrom(built.redeem));
  function spend(secret, side, mutate = false) {
    const rows = built.outputs[side].map((row, index) => ({
      value: mutate && index === 0 ? row.amount + 1n : row.amount,
      spk: p2pkScript(row.key),
    }));
    const sigScript = unhex(settleSignatureScriptHex(built.redeem, secret));
    const inputs = built.coins.map((coin, index) => ({
      txid: Uint8Array.from({ length: 32 }, (_, i) => (index + 1 + i) & 0xff),
      index: 0,
      amount: coin.amount,
      sequence: 0n,
      sigop: 1,
      sigScript: index === 0 ? sigScript : new Uint8Array(),
      spk: lock,
      daa: 474_000_000n,
    }));
    const blob = replayBlob({ inputs, outputs: rows, executeIndex: 0 });
    return { ...runReplay(blob), outputs: rows.map((row) => row.value.toString()), redeemLen: built.redeem.length };
  }
  const sideB = spend(secretB, 1, false);
  let sideBTry = sideB;
  if (!sideB.ok && /ExceededCommittedScriptUnits/i.test(sideB.error)) {
    // declared sigop is only a budget. The settle path executes no checksig.
  }
  return {
    maxPositions: MAX_POSITIONS,
    won: { total: won.total.toString(), fee: won.fee.toString(), line1: won.lines[1].returned.toString() },
    lost: {
      line1: lost.lines[1].returned.toString(),
      operator: lost.lines[1].operator.toString(),
      treasury: lost.lines[1].treasury.toString(),
      line0: lost.lines[0].returned.toString(),
    },
    ninth,
    immediate,
    settleFee: built.settleFee.toString(),
    sideB: { ok: sideBTry.ok, error: sideBTry.error, outputs: sideBTry.outputs, redeemLen: sideBTry.redeemLen },
    sideA: (() => {
      const row = spend(secretA, 0, false);
      return { ok: row.ok, error: row.error, outputs: row.outputs };
    })(),
    changed: (() => {
      const row = spend(secretB, 1, true);
      return { ok: row.ok, error: row.error };
    })(),
    witnessSha: sideB.ok ? createHash('sha256').update(unhex(settleSignatureScriptHex(built.redeem, secretB))).digest('hex') : '',
  };
}

function p2shScriptHexFrom(redeem) {
  return `aa20${hex(blake2b(redeem, { dkLen: 32 }))}87`;
}

function liveState(white, black, fee, stake) {
  return encodeState({
    turn: 'w',
    castling: parseCastling('KQkq'),
    phase: PHASE.LIVE,
    lastDaa: 571000000n,
    whiteLeft: 18000,
    blackLeft: 18000,
    whiteKey: white.xonly,
    blackKey: black.xonly,
    feeKey: fee.xonly,
    stakeSompi: stake,
  });
}

function machineSpend(kind, extra = false) {
  const white = key(7);
  const black = key(8);
  const fee = key(9);
  const stake = 100_000_000n;
  const state = liveState(white, black, fee, stake);
  const decoded = decodeState(state);
  const current = redeemChess(state);
  const amount = stake * 2n;
  const win = winnerSompi(stake);
  const feeAmt = feeSompi(stake);
  const share = drawShareSompi(stake);
  const witness = kind === 'timeout' ? timeoutWitness()
    : kind === 'draw' ? drawWitness()
      : kind === 'refund' ? refundWitness()
        : resignWitness();
  let outputs;
  let lockTime = 0n;
  if (kind === 'draw') {
    outputs = [
      { value: share, spk: p2pkScript(white.xonly) },
      { value: share, spk: p2pkScript(black.xonly) },
      { value: feeAmt, spk: p2pkScript(fee.xonly) },
    ];
  } else if (kind === 'refund') {
    outputs = [{ value: stake, spk: p2pkScript(white.xonly) }];
  } else {
    outputs = [
      { value: win, spk: p2pkScript(waitingKey(decoded)) },
      { value: feeAmt, spk: p2pkScript(fee.xonly) },
    ];
    if (kind === 'timeout') lockTime = deadlineDaa(decoded);
  }
  if (extra) outputs.push({ value: 1000n, spk: p2pkScript(key(7).xonly) });
  const spk = unhex(p2shScriptHex(current));
  const txid = new Uint8Array(32).fill(0x11);
  const tail = signatureScript(current, witness);
  function attempt(sigop) {
    const blob = replayBlob({
      lockTime,
      inputs: [{
        txid, index: 0, amount, sequence: 0n, sigop, sigScript: tail, spk, daa: 571000000n,
      }],
      outputs,
    });
    return { ...runReplay(blob), sigop };
  }
  let row = attempt(1);
  if (!row.ok && /ExceededCommittedScriptUnits|script unit/i.test(row.error)) row = attempt(2);
  return {
    ok: row.ok,
    error: row.error,
    sigop: row.sigop,
    lockTime: lockTime.toString(),
    outputs: outputs.map((item) => item.value.toString()),
  };
}

function compileMatch(white, black, fee) {
  const dir = '/tmp/covex-chess-spend';
  execFileSync('mkdir', ['-p', dir]);
  const source = readFileSync('/home/kasparov/work/covex-studio/covenant/chess/ChessMatch.sil', 'utf8');
  writeFileSync(`${dir}/ChessMatch.sil`, source);
  const bytesOf = (arr) => ({ kind: 'bytes', value: [...arr], data: [...arr] });
  const int = (value) => ({ kind: 'int', value, data: value });
  writeFileSync(`${dir}/ctor.json`, JSON.stringify([
    bytesOf(white.xonly), bytesOf(black.xonly), bytesOf(fee.xonly),
    int(100000000), int(571000000), int(18000), int(18000),
  ]));
  execFileSync(SILVERC, [`${dir}/ChessMatch.sil`, '--constructor-args', `${dir}/ctor.json`, '-o', `${dir}/out.json`], { stdio: 'pipe' });
  const out = JSON.parse(readFileSync(`${dir}/out.json`, 'utf8'));
  const contract = out.contracts?.ChessMatch || {};
  const redeem = Uint8Array.from(contract.compiled?.bytecode || []);
  return { redeem, entries: contract.entries || {} };
}

function tagOf(entries, name) {
  const text = entries?.[name]?.dispatch_tag || '';
  if (!/^[0-9a-f]{8}$/i.test(text)) throw new Error(`missing tag ${name}`);
  return unhex(text);
}

function silverSpend({ redeem, tag, signers, outputs, amount, daa, sigop, lockTime = 0n }) {
  const spk = unhex(p2shScriptHex(redeem));
  const txid = new Uint8Array(32).fill(0x22);
  const shapedInputs = [{
    txid, index: 0, amount, sequence: 0n, sigop, sigScript: new Uint8Array(), spk, daa,
  }];
  const sigs = signers.map((secret) => signHop({
    inputs: shapedInputs,
    outputs,
    inputIndex: 0,
    secret,
    sigop,
    lockTime,
  }).sig65);
  // sig65 is the push opcode plus the 65-byte signature. The tag and redeem are pushed after it.
  const tail = signatureScript(redeem, [tag]);
  const sigScript = Uint8Array.from(sigs.flatMap((item) => [...item]).concat([...tail]));
  const blob = replayBlob({
    lockTime,
    inputs: [{ ...shapedInputs[0], sigScript }],
    outputs,
  });
  return { ...runReplay(blob), sigop };
}

function acceptSilver(spec) {
  let row = silverSpend({ ...spec, sigop: spec.sigop || 1 });
  if (!row.ok && /ExceededCommittedScriptUnits|script unit/i.test(row.error)) {
    row = silverSpend({ ...spec, sigop: (spec.sigop || 1) + 1 });
  }
  if (!row.ok && /ExceededCommittedScriptUnits|script unit/i.test(row.error)) {
    row = silverSpend({ ...spec, sigop: (spec.sigop || 1) + 2 });
  }
  return { ok: row.ok, error: row.error, sigop: row.sigop };
}

function compiledEntries() {
  const white = key(7);
  const black = key(8);
  const fee = key(9);
  const stranger = key(4);
  const built = compileMatch(white, black, fee);
  const stake = 100_000_000n;
  const total = stake * 2n;
  const feeAmt = (total * 200n) / 10000n;
  const win = total - feeAmt;
  const share = win / 2n;
  const pay = [
    { value: win, spk: p2pkScript(black.xonly) },
    { value: feeAmt, spk: p2pkScript(fee.xonly) },
  ];
  const drawn = [
    { value: share, spk: p2pkScript(white.xonly) },
    { value: share, spk: p2pkScript(black.xonly) },
    { value: feeAmt, spk: p2pkScript(fee.xonly) },
  ];
  const amount = total;
  const ready = 571000000n + 18000n;
  const early = 571000000n;
  const whiteTag = tagOf(built.entries, 'whiteTimeout');
  const blackTag = tagOf(built.entries, 'blackTimeout');
  const resignTag = tagOf(built.entries, 'resign');
  const drawTag = tagOf(built.entries, 'draw');
  const whiteOk = acceptSilver({
    redeem: built.redeem, tag: whiteTag, signers: [white.secret], outputs: pay, amount, daa: ready, lockTime: ready,
  });
  const whiteEarly = acceptSilver({
    redeem: built.redeem, tag: whiteTag, signers: [white.secret], outputs: pay, amount, daa: early, lockTime: early,
  });
  const whiteWrong = acceptSilver({
    redeem: built.redeem, tag: whiteTag, signers: [black.secret], outputs: pay, amount, daa: ready, lockTime: ready,
  });
  const whiteChanged = acceptSilver({
    redeem: built.redeem,
    tag: whiteTag,
    signers: [white.secret],
    outputs: [{ value: win + 1n, spk: pay[0].spk }, pay[1]],
    amount,
    daa: ready,
    lockTime: ready,
  });
  const blackOk = acceptSilver({
    redeem: built.redeem, tag: blackTag, signers: [black.secret], outputs: pay, amount, daa: ready, lockTime: ready,
  });
  const resignOk = acceptSilver({
    redeem: built.redeem, tag: resignTag, signers: [white.secret], outputs: pay, amount, daa: ready,
  });
  const resignStranger = acceptSilver({
    redeem: built.redeem, tag: resignTag, signers: [stranger.secret], outputs: pay, amount, daa: ready,
  });
  let drawOk = acceptSilver({
    redeem: built.redeem, tag: drawTag, signers: [white.secret, black.secret], outputs: drawn, amount, daa: ready, sigop: 2,
  });
  if (!drawOk.ok) {
    const flipped = acceptSilver({
      redeem: built.redeem, tag: drawTag, signers: [black.secret, white.secret], outputs: drawn, amount, daa: ready, sigop: 2,
    });
    drawOk = { ...flipped, flipped: true };
  }
  const drawChanged = acceptSilver({
    redeem: built.redeem,
    tag: drawTag,
    signers: drawOk.flipped ? [black.secret, white.secret] : [white.secret, black.secret],
    outputs: [{ value: share + 1n, spk: drawn[0].spk }, drawn[1], drawn[2]],
    amount,
    daa: ready,
    sigop: 2,
  });
  return {
    redeemLen: built.redeem.length,
    whiteTimeout: whiteOk,
    whiteEarly: { ok: whiteEarly.ok, error: whiteEarly.error },
    whiteWrong: { ok: whiteWrong.ok, error: whiteWrong.error },
    whiteChanged: { ok: whiteChanged.ok, error: whiteChanged.error },
    blackTimeout: blackOk,
    resign: resignOk,
    resignStranger: { ok: resignStranger.ok, error: resignStranger.error },
    draw: drawOk,
    drawChanged: { ok: drawChanged.ok, error: drawChanged.error },
  };
}

function machinePayouts() {
  return {
    timeout: machineSpend('timeout'),
    timeoutChange: machineSpend('timeout', true),
    resign: machineSpend('resign'),
    draw: machineSpend('draw'),
    refund: machineSpend('refund'),
  };
}

const chessCompile = compileChess();
const redeemHex = hex(Uint8Array.from(chessCompile.redeem));
const report = {
  chessCompileKeys: chessCompile.keys,
  chessRedeemLen: chessCompile.redeem.length,
  chessEntries: chessCompile.entries,
  opcodes: opcodeList(redeemHex),
  chess: chessHop(),
  machine: machinePayouts(),
  compiled: compiledEntries(),
  pool: poolProof(),
};
writeFileSync('/tmp/covex-engine-proof.json', JSON.stringify(report, (k, v) => (typeof v === 'bigint' ? v.toString() : v), 2));
const brief = {
  chessRedeemLen: report.chessRedeemLen,
  entries: report.chessEntries,
  opcodeCount: report.opcodes.length,
  opcodesHead: report.opcodes.slice(0, 12),
  chess: {
    illegal: report.chess.illegal,
    san: report.chess.san,
    nextAddress: report.chess.nextAddress,
    legal: { ok: report.chess.legal.ok, error: report.chess.legal.error, sigop: report.chess.legal.sigop, bumped: report.chess.legal.bumped || false },
    badBoard: report.chess.badBoard,
    wrongSide: report.chess.wrongSide,
    wrongAmount: report.chess.wrongAmount,
    witnessSha: report.chess.witnessSha,
    wrapMatches: report.chess.wrapMatches,
  },
  machine: report.machine,
  compiled: report.compiled,
  pool: report.pool,
};
console.log(JSON.stringify(brief, null, 2));
