// Two-outcome pool redeem script. Byte layout matches backend two_outcome_pool.rs.
// The chain checks blake2b(secret). Settlement needs no signature. Refund pays the
// owner of one coin after the absolute DAA deadline. This module builds bytes. It
// does not broadcast and it does not mark the pool as deployable.

import { schnorr } from '@noble/curves/secp256k1';
import { pushData } from '../redeemer/covenantRedeemer.js';

export const MAX_POSITIONS = 8;
// The local engine accepted the canonical fee-first settlement and rejected a
// changed output. planFund and planRefund are the funding check and the recovery.
export const POOL_ENGINE_FUNDED = true;
export const MAX_FEE_BPS = 1000;
export const DUST_SOMPI = 10000n;
export const IMMEDIATE_DEADLINE_DAA = 9000000000n;
export const LOCK_TIME_THRESHOLD = 500000000000n;

const OP_IF = 0x63;
const OP_ELSE = 0x67;
const OP_ENDIF = 0x68;
const OP_DROP = 0x75;
const OP_DUP = 0x76;
const OP_EQUAL = 0x87;
const OP_EQUAL_VERIFY = 0x88;
const OP_SUB = 0x94;
const OP_NUM_EQUAL = 0x9c;
const OP_NUM_EQUAL_VERIFY = 0x9d;
const OP_BLAKE2B = 0xaa;
const OP_CHECKSIG = 0xac;
const OP_CLTV = 0xb0;
const OP_TRUE = 0x51;
const OP_TX_INPUT_COUNT = 0xb3;
const OP_TX_OUTPUT_COUNT = 0xb4;
const OP_TX_INPUT_AMOUNT = 0xbe;
const OP_TX_INPUT_SPK = 0xbf;
const OP_TX_OUTPUT_AMOUNT = 0xc2;
const OP_TX_OUTPUT_SPK = 0xc3;

function fail(message) {
  throw new Error(message);
}

function u64(value, label = 'amount overflow') {
  const n = typeof value === 'bigint' ? value : BigInt(value);
  if (n < 0n || n > 0xffffffffffffffffn) fail(label);
  return n;
}

function bytesToHex(bytes) {
  return [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

function hexToBytes(hex) {
  const text = String(hex || '').trim().toLowerCase().replace(/^0x/, '');
  if (!/^[0-9a-f]*$/.test(text) || text.length % 2 !== 0) fail('Expected hex.');
  const out = new Uint8Array(text.length / 2);
  for (let i = 0; i < out.length; i += 1) out[i] = Number.parseInt(text.slice(i * 2, i * 2 + 2), 16);
  return out;
}

function sameBytes(left, right) {
  if (left.length !== right.length) return false;
  for (let i = 0; i < left.length; i += 1) if (left[i] !== right[i]) return false;
  return true;
}

/** Minimal positive script number, with the sign pad add_i64 uses. */
function scriptNumberLE(n) {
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

/** add_u64 / add_lock_time. No sign pad. */
function lockTimeBytes(n) {
  const v = u64(n);
  if (v === 0n) return new Uint8Array(0);
  const bytes = [];
  let rest = v;
  while (rest > 0n) {
    bytes.push(Number(rest & 0xffn));
    rest >>= 8n;
  }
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
    const chunk = value instanceof Uint8Array ? value : Uint8Array.from(value);
    this.parts.push(chunk);
    this.length += chunk.length;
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
    this.bytes(pushData(scriptNumberLE(v)));
  }

  data(value) {
    const chunk = value instanceof Uint8Array ? value : Uint8Array.from(value);
    this.bytes(pushData(chunk));
  }

  lock(n) {
    this.bytes(pushData(lockTimeBytes(n)));
  }

  p2pk(xonly) {
    const key = xonly instanceof Uint8Array ? xonly : hexToBytes(xonly);
    if (key.length !== 32) fail('A public key is 32 bytes.');
    const spk = new Uint8Array(36);
    spk[2] = 0x20;
    spk.set(key, 3);
    spk[35] = OP_CHECKSIG;
    this.data(spk);
  }

  finish() {
    const out = new Uint8Array(this.length);
    let offset = 0;
    for (const part of this.parts) {
      out.set(part, offset);
      offset += part.length;
    }
    return out;
  }
}

function checkRates(rates) {
  const names = ['feeBps', 'cushionBps', 'operatorBps', 'treasuryBps'];
  const values = names.map((name) => rates[name]);
  values.forEach((value, index) => {
    if (!Number.isInteger(value) || value < 0 || value > 10000) {
      fail(`${names[index]} must be from 0 to 10000.`);
    }
  });
  if (rates.feeBps > MAX_FEE_BPS) fail('The fee is at most 10 percent.');
  if (rates.cushionBps + rates.operatorBps + rates.treasuryBps !== 10000) {
    fail('The extra-amount split must add up to 100 percent.');
  }
}

function parse32(value, what) {
  const key = value instanceof Uint8Array ? value : hexToBytes(value);
  if (key.length !== 32) fail(`${what} is 32 bytes.`);
  return key;
}

function asKey(value, what) {
  const key = parse32(value, what);
  try {
    schnorr.utils.lift_x(BigInt(`0x${bytesToHex(key)}`));
  } catch {
    fail(`${what} is not a schnorr public key.`);
  }
  return key;
}

function ratesOf(rates) {
  return {
    feeBps: Number(rates.feeBps ?? rates.fee_bps ?? 200),
    cushionBps: Number(rates.cushionBps ?? rates.cushion_bps ?? 5000),
    operatorBps: Number(rates.operatorBps ?? rates.operator_bps ?? 2500),
    treasuryBps: Number(rates.treasuryBps ?? rates.treasury_bps ?? 2500),
  };
}

/**
 * Integer sompi settlement. Fee leaves the losing stake first. Any remainder is
 * a haircut on the resolving side, in position order, and the last resolving
 * position takes what is left. A failed extra stake pays the frozen split.
 */
export function settleSompi(positions, winningSide, rates) {
  const split = ratesOf(rates);
  checkRates(split);
  if (winningSide !== 0 && winningSide !== 1) fail('The resolving side must be 0 or 1.');
  const rows = Array.isArray(positions) ? positions : [];
  if (rows.length === 0) fail('The pool needs a position.');
  if (rows.length > MAX_POSITIONS) fail(`The pool holds at most ${MAX_POSITIONS} positions.`);
  const pool = [0n, 0n];
  const extra = [0n, 0n];
  const parsed = rows.map((row) => {
    if (row.side !== 0 && row.side !== 1) fail('Each position names side 0 or side 1.');
    const stake = u64(row.stake ?? row.stakeU ?? 0);
    const more = u64(row.extra ?? row.max ?? row.maxU ?? 0);
    if (stake === 0n) fail('Each position needs an amount.');
    pool[row.side] += stake;
    extra[row.side] += more;
    return { side: row.side, stake, extra: more };
  });
  if (pool[0] === 0n || pool[1] === 0n) fail('The pool needs an amount on both outcomes.');
  const total = pool[0] + pool[1] + extra[0] + extra[1];
  const stakeSum = pool[0] + pool[1];
  const rawFee = total * BigInt(split.feeBps) / 10000n;
  const fee = rawFee < stakeSum ? rawFee : stakeSum;
  const lose = 1 - winningSide;
  const feeFromLose = fee < pool[lose] ? fee : pool[lose];
  let feeFromWin = fee - feeFromLose;
  const netLosing = pool[lose] - feeFromLose;
  const winStake = pool[winningSide];
  const denom = winStake + extra[winningSide];
  const lines = parsed.map((row, index) => {
    if (row.side !== winningSide) {
      const cushion = row.extra * BigInt(split.cushionBps) / 10000n;
      const operator = row.extra * BigInt(split.operatorBps) / 10000n;
      const treasury = row.extra - cushion - operator;
      return { returned: cushion, operator, treasury };
    }
    const later = parsed.slice(index + 1).reduce((sum, item) => (
      item.side === winningSide ? sum + item.stake : sum
    ), 0n);
    const haircut = winStake === 0n || feeFromWin === 0n
      ? 0n
      : (later === 0n ? feeFromWin : row.stake * feeFromWin / winStake);
    const capped = haircut > row.stake ? row.stake : haircut;
    feeFromWin -= capped;
    const weight = row.stake + row.extra;
    const profit = denom === 0n ? 0n : weight * netLosing / denom;
    return { returned: row.stake - capped + row.extra + profit, operator: 0n, treasury: 0n };
  });
  if (feeFromWin !== 0n) fail('The fee does not fit on the resolving side.');
  const returned = lines.reduce((sum, line) => sum + line.returned, 0n);
  const operator = lines.reduce((sum, line) => sum + line.operator, 0n);
  const treasury = lines.reduce((sum, line) => sum + line.treasury, 0n);
  if (returned + operator + treasury + fee !== total) fail('The outputs do not add up to the coins.');
  return { total, fee, lines };
}

export function coinsFor(positions) {
  const used = [];
  return (positions || []).map((row, index) => {
    const economic = u64(row.stake) + u64(row.extra ?? 0);
    let amount = economic;
    while (used.some((item) => item === amount)) amount += 1n;
    used.push(amount);
    return { index, amount, marker: amount - economic };
  });
}

function addAmount(outs, amount, key, role, position) {
  if (amount === 0n) return;
  if (role !== 'owner') {
    const existing = outs.find((item) => item.role === role && sameBytes(item.key, key));
    if (existing) {
      existing.amount += amount;
      return;
    }
  }
  outs.push({ amount, key, role, position });
}

export function chainOutputs(settlement, coins, terms, miner) {
  const outs = [];
  let folded = 0n;
  settlement.lines.forEach((line, index) => {
    const coin = coins[index];
    const pay = line.returned + coin.marker;
    if (pay === 0n) return;
    if (pay < DUST_SOMPI) {
      folded += pay;
      return;
    }
    outs.push({
      amount: pay,
      key: terms.positions[coin.index].owner,
      role: 'owner',
      position: coin.index,
    });
  });
  const operator = settlement.lines.reduce((sum, line) => sum + line.operator, 0n);
  const treasury = settlement.lines.reduce((sum, line) => sum + line.treasury, 0n);
  addAmount(outs, operator, terms.operatorKey, 'operator', null);
  addAmount(outs, treasury, terms.treasuryKey, 'treasury', null);
  addAmount(outs, settlement.fee + folded, terms.feeKey, 'fee', null);
  if (outs.length === 0) fail('The pool has no payable output.');
  const feeAt = outs.findIndex((item) => item.role === 'fee');
  if (feeAt >= 0) {
    if (outs[feeAt].amount <= miner) fail('The pool fee is too small to pay the network fee.');
    outs[feeAt].amount -= miner;
    if (outs[feeAt].amount < DUST_SOMPI) fail('The pool fee is too small to pay the network fee.');
  } else {
    let largest = 0;
    outs.forEach((item, index) => {
      if (item.amount > outs[largest].amount) largest = index;
    });
    if (outs[largest].amount <= miner || outs[largest].amount - miner < DUST_SOMPI) {
      fail('The pool is too small to pay the network fee.');
    }
    outs[largest].amount -= miner;
  }
  const paid = outs.reduce((sum, item) => sum + item.amount, 0n);
  const locked = coins.reduce((sum, coin) => sum + coin.amount, 0n);
  if (paid + miner !== locked) fail('The chain outputs do not add up to the locked coins.');
  return outs;
}

export function massFee(inputCount, redeemLen, sigops, outputCount) {
  const inputs = BigInt(inputCount);
  const outputs = BigInt(outputCount);
  const sigScript = 70n + 3n + BigInt(redeemLen);
  let size = 2n + 8n + 8n + 8n + 20n + 8n + 32n + 8n;
  size += inputs * (32n + 4n + 8n + sigScript + 8n);
  const outScript = 36n;
  size += outputs * (8n + 2n + 8n + outScript);
  const spkMass = outputs * (2n + outScript) * 10n;
  const mass = size + spkMass + inputs * BigInt(sigops) * 1000n;
  const transient = size * 2n;
  const used = mass > transient ? mass : transient;
  const exact = used * 100n;
  const withMargin = exact + exact / 4n;
  return withMargin > DUST_SOMPI ? withMargin : DUST_SOMPI;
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
    script.p2pk(row.key);
    script.byte(OP_EQUAL_VERIFY);
  });
}

function emitInputs(script, coins) {
  script.byte(OP_TX_INPUT_COUNT);
  script.i64(coins.length);
  script.byte(OP_NUM_EQUAL_VERIFY);
  coins.forEach((coin, index) => {
    script.i64(index);
    script.byte(OP_TX_INPUT_AMOUNT);
    script.i64(coin.amount);
    script.byte(OP_NUM_EQUAL_VERIFY);
  });
  for (let index = 1; index < coins.length; index += 1) {
    script.i64(index);
    script.byte(OP_TX_INPUT_SPK);
    script.i64(0);
    script.byte(OP_TX_INPUT_SPK);
    script.byte(OP_EQUAL_VERIFY);
  }
}

function emitRefund(script, terms, coins, refundFee) {
  script.lock(terms.deadlineDaa);
  script.byte(OP_CLTV);
  script.byte(OP_TX_INPUT_COUNT);
  script.i64(1);
  script.byte(OP_NUM_EQUAL_VERIFY);
  script.byte(OP_TX_OUTPUT_COUNT);
  script.i64(1);
  script.byte(OP_NUM_EQUAL_VERIFY);
  script.i64(0);
  script.byte(OP_TX_INPUT_AMOUNT);
  script.byte(OP_DUP);
  script.i64(refundFee);
  script.byte(OP_SUB);
  script.i64(0);
  script.byte(OP_TX_OUTPUT_AMOUNT);
  script.byte(OP_NUM_EQUAL_VERIFY);
  coins.forEach((coin, ordinal) => {
    script.byte(OP_DUP);
    script.i64(coin.amount);
    script.byte(OP_NUM_EQUAL);
    script.byte(OP_IF);
    script.byte(OP_DROP);
    script.i64(0);
    script.byte(OP_TX_OUTPUT_SPK);
    script.p2pk(terms.positions[coin.index].owner);
    script.byte(OP_EQUAL_VERIFY);
    script.data(terms.positions[coin.index].owner);
    script.byte(OP_CHECKSIG);
    if (ordinal + 1 !== coins.length) script.byte(OP_ELSE);
  });
  script.byte(OP_ELSE);
  script.byte(OP_DROP);
  script.i64(0);
  coins.forEach(() => script.byte(OP_ENDIF));
}

function normalizeTerms(terms) {
  const split = ratesOf(terms.rates || terms);
  checkRates(split);
  const hA = parse32(terms.hA || terms.h_a, 'The first outcome hash');
  const hB = parse32(terms.hB || terms.h_b, 'The second outcome hash');
  if (sameBytes(hA, hB)) fail('The two outcome hashes are the same.');
  const deadline = u64(terms.deadlineDaa ?? terms.deadline_daa ?? 0);
  if (deadline === 0n || deadline === IMMEDIATE_DEADLINE_DAA || deadline >= LOCK_TIME_THRESHOLD) {
    fail('Schedule the resolution first. An immediate request has no deadline the pool can refund against.');
  }
  const positions = terms.positions || [];
  if (positions.length > MAX_POSITIONS) fail(`The pool holds at most ${MAX_POSITIONS} positions.`);
  return {
    positions: positions.map((row) => ({
      owner: asKey(row.owner, 'An owner address'),
      side: row.side,
      stake: u64(row.stake),
      extra: u64(row.extra ?? 0),
    })),
    hA,
    hB,
    deadlineDaa: deadline,
    rates: split,
    feeKey: asKey(terms.feeKey || terms.fee_key, 'The fee address'),
    operatorKey: asKey(terms.operatorKey || terms.operator_key, 'The operator address'),
    treasuryKey: asKey(terms.treasuryKey || terms.treasury_key, 'The treasury address'),
  };
}

function buildWithFees(rawTerms, settleFee, refundFee) {
  const terms = normalizeTerms(rawTerms);
  const economic = terms.positions.map((row) => ({ stake: row.stake, extra: row.extra }));
  const coins = coinsFor(economic);
  for (const coin of coins) {
    if (coin.amount <= refundFee || coin.amount - refundFee < DUST_SOMPI) {
      fail('A position is too small to refund after the network fee.');
    }
  }
  const settleA = settleSompi(terms.positions, 0, terms.rates);
  const settleB = settleSompi(terms.positions, 1, terms.rates);
  const outputsA = chainOutputs(settleA, coins, terms, settleFee);
  const outputsB = chainOutputs(settleB, coins, terms, settleFee);
  const script = new Writer();
  script.byte(OP_IF);
  script.byte(OP_BLAKE2B);
  script.byte(OP_DUP);
  script.data(terms.hA);
  script.byte(OP_EQUAL);
  script.byte(OP_IF);
  script.byte(OP_DROP);
  emitOutputs(script, outputsA);
  script.byte(OP_ELSE);
  script.data(terms.hB);
  script.byte(OP_EQUAL_VERIFY);
  emitOutputs(script, outputsB);
  script.byte(OP_ENDIF);
  emitInputs(script, coins);
  script.byte(OP_TRUE);
  script.byte(OP_ELSE);
  emitRefund(script, terms, coins, refundFee);
  script.byte(OP_ENDIF);
  const redeem = script.finish();
  if (redeem.length > 10000) fail('The redeem script is over the 10000 byte deploy cap.');
  let sigops = 0;
  for (const byte of redeem) if (byte === OP_CHECKSIG) sigops += 1;
  return {
    redeem,
    redeemHex: bytesToHex(redeem),
    coins,
    outputs: [outputsA, outputsB],
    settleFee,
    refundFee,
    sigops,
  };
}

export function compilePool(terms) {
  let settleFee = DUST_SOMPI;
  let refundFee = DUST_SOMPI;
  let last = 'The pool script did not build.';
  for (let pass = 0; pass < 8; pass += 1) {
    try {
      const built = buildWithFees(terms, settleFee, refundFee);
      const outputs = Math.max(built.outputs[0].length, built.outputs[1].length);
      const needSettle = massFee(built.coins.length, built.redeem.length, built.sigops, outputs);
      const needRefund = massFee(1, built.redeem.length, built.sigops, 1);
      if (needSettle <= settleFee && needRefund <= refundFee) return built;
      settleFee = settleFee > needSettle ? settleFee : needSettle;
      refundFee = refundFee > needRefund ? refundFee : needRefund;
    } catch (error) {
      last = error instanceof Error ? error.message : String(error);
      if (last.includes('network fee')) {
        settleFee = (settleFee * 2n) > DUST_SOMPI ? settleFee * 2n : DUST_SOMPI;
        refundFee = (refundFee * 2n) > DUST_SOMPI ? refundFee * 2n : DUST_SOMPI;
        continue;
      }
      throw error;
    }
  }
  fail(last);
}

export function xonlyFromSecret(secret) {
  const raw = secret instanceof Uint8Array ? secret : hexToBytes(secret);
  if (raw.length !== 32) fail('A secret key is 32 bytes.');
  return schnorr.getPublicKey(raw);
}
