import { lockedSompiFromKas, legacyKasDecimal } from '../deployQuote.js';
import { uint64 } from '../exactUint.js';
// Browser transactions for a frozen two-outcome pool.
// The redeem script is compiled here from the public pool record. A posted
// script hex is not an input. Settlement carries the revealed secret and needs
// no signature. A refund is the owner's signature after the deadline.
// Sequence 0 leaves the relative lock already satisfied once the coin is
// confirmed. The absolute deadline is checked inside the script. Kaspad 2.1
// accepted that refund on simnet.

import { blake2b } from '@noble/hashes/blake2b';
import { pushData } from '../redeemer/covenantRedeemer.js';
import { outputScriptForAddress } from '../redeemer/spendSighash.js';
import { encodeKaspaAddress, ADDRESS_VERSION, schnorrXonlyHexFromAddress } from '../multiparty/kaspaAddress.js';
import { minStandardFeeForShape } from '../../wallet/core/feeMass.js';
import { compilePool } from './script.js';
import { outcomeForSecret } from './terms.js';

const CHANGE_DUST = 10000n;
const P2PK_SIG_LEN = 66n;
const UNIT = 100_000_000n;

export const REFUND_SEQUENCE = 0n;

function fail(message) {
  throw new Error(message);
}

export function kasToSompi(amount) {
  const text = typeof amount === 'number' ? legacyKasDecimal(amount) : amount;
  const n = typeof amount === 'bigint' ? uint64(amount) : lockedSompiFromKas(text);
  if (n === null) fail('Amounts are decimal KAS with at most 8 places.');
  return n;
}

export function sompiToKasText(value) {
  const n = typeof value === 'bigint' ? value : BigInt(value);
  const whole = n / UNIT;
  const frac = (n % UNIT).toString().padStart(8, '0').replace(/0+$/, '');
  return frac ? `${whole}.${frac}` : String(whole);
}

function hexToBytes(hex) {
  const text = String(hex || '').trim().toLowerCase().replace(/^0x/, '');
  if (!/^[0-9a-f]*$/.test(text) || text.length % 2) fail('Expected hex.');
  const out = new Uint8Array(text.length / 2);
  for (let i = 0; i < out.length; i += 1) out[i] = Number.parseInt(text.slice(i * 2, i * 2 + 2), 16);
  return out;
}

function bytesToHex(bytes) {
  return [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

export function countParsedSigops(script) {
  const bytes = script instanceof Uint8Array ? script : hexToBytes(script);
  let i = 0;
  let count = 0;
  while (i < bytes.length) {
    const op = bytes[i];
    i += 1;
    if (op === 0xac) count += 1;
    if (op >= 1 && op <= 0x4b) i += op;
    else if (op === 0x4c) {
      const len = bytes[i];
      i += 1 + len;
    } else if (op === 0x4d) {
      const len = bytes[i] | (bytes[i + 1] << 8);
      i += 2 + len;
    } else if (op === 0x4e) {
      const len = bytes[i] | (bytes[i + 1] << 8) | (bytes[i + 2] << 16) | ((bytes[i + 3] << 24) >>> 0);
      i += 4 + len;
    }
  }
  return count;
}

function xonlyOf(address, what) {
  const hex = schnorrXonlyHexFromAddress(address);
  if (!hex) fail(`${what} must be a schnorr Kaspa address.`);
  return hexToBytes(hex);
}

function assertFrozen(pool) {
  if (!pool?.frozen) fail('Freeze the position list before locking. A later position is a new pool.');
}

export function compilePublicPool(pool) {
  if (!pool || !Array.isArray(pool.positions) || !Array.isArray(pool.hashes)) {
    fail('The pool record is incomplete.');
  }
  const legs = pool.legs || {};
  const built = compilePool({
    positions: pool.positions.map((row) => ({
      owner: xonlyOf(row.owner, 'An owner address'),
      side: row.side,
      stake: kasToSompi(row.stake),
      extra: kasToSompi(row.extra ?? 0),
    })),
    hA: pool.hashes[0],
    hB: pool.hashes[1],
    deadlineDaa: pool.deadline_daa,
    rates: {
      feeBps: pool.fee_bps,
      cushionBps: pool.cushion_bps,
      operatorBps: pool.operator_bps,
      treasuryBps: pool.treasury_bps,
    },
    feeKey: xonlyOf(legs.fee, 'The fee address'),
    operatorKey: xonlyOf(legs.operator, 'The operator address'),
    treasuryKey: xonlyOf(legs.treasury, 'The treasury address'),
  });
  const hash = blake2b(built.redeem, { dkLen: 32 });
  return {
    ...built,
    scriptHex: `aa20${bytesToHex(hash)}87`,
    address: encodeKaspaAddress(hash, { version: ADDRESS_VERSION.SCRIPT_HASH }),
    parsedSigops: countParsedSigops(built.redeem),
  };
}

function payerOf(address) {
  const hex = schnorrXonlyHexFromAddress(address);
  if (!hex) fail('Connect a schnorr Kaspa address.');
  return { xonlyHex: hex, scriptHex: `20${hex}ac` };
}

function coinsFrom(utxos, scriptHex) {
  const want = String(scriptHex || '').toLowerCase();
  return [...(utxos || [])]
    .map((utxo) => ({
      txid: String(utxo.txid || '').toLowerCase(),
      index: Number(utxo.index),
      amount: BigInt(utxo.amountSompi ?? utxo.amount ?? 0),
      scriptHex: String(utxo.scriptHex || '').trim().toLowerCase(),
    }))
    .filter((utxo) => utxo.amount > 0n && /^[0-9a-f]{64}$/.test(utxo.txid) && (!want || utxo.scriptHex === want))
    .sort((a, b) => (a.amount === b.amount ? a.txid.localeCompare(b.txid) || a.index - b.index : (a.amount > b.amount ? -1 : 1)));
}

function pickCoins(coins, need, outputLens) {
  const selected = [];
  let total = 0n;
  const quote = (count, lens) => minStandardFeeForShape(
    Array.from({ length: count }, () => ({ sigScriptLen: P2PK_SIG_LEN, sigOps: 1n })),
    lens,
    0,
  );
  for (const coin of coins) {
    selected.push(coin);
    total += coin.amount;
    let fee = quote(selected.length, [...outputLens, 34n]);
    let change = total - need - fee;
    if (change < 0n) {
      fee = quote(selected.length, outputLens);
      change = total - need - fee;
    }
    if (change < 0n) continue;
    if (change > 0n && change < CHANGE_DUST) {
      fee += change;
      change = 0n;
    }
    if (total >= need + fee) return { selected, fee, change };
  }
  fail('This wallet needs more KAS for the coins and the network fee.');
}

export function lockedAmounts(utxos, scriptHex) {
  return coinsFrom(utxos, scriptHex).map((coin) => coin.amount);
}

export function planFund({ pool, poolUtxos, walletUtxos, fromAddress }) {
  assertFrozen(pool);
  const built = compilePublicPool(pool);
  const present = new Set(lockedAmounts(poolUtxos, built.scriptHex).map((amount) => amount.toString()));
  const missing = built.coins.filter((coin) => !present.has(coin.amount.toString()));
  if (!missing.length) fail('Every position is already locked.');
  const payer = payerOf(fromAddress);
  const need = missing.reduce((sum, coin) => sum + coin.amount, 0n);
  const outputLens = missing.map(() => 35n);
  const { selected, fee, change } = pickCoins(coinsFrom(walletUtxos, payer.scriptHex), need, outputLens);
  const changeScript = outputScriptForAddress(fromAddress);
  const outputs = missing.map((coin) => ({
    valueSompi: coin.amount,
    scriptVersion: 0,
    scriptHex: built.scriptHex,
  }));
  if (change > 0n) {
    outputs.push({ valueSompi: change, scriptVersion: changeScript.version, scriptHex: changeScript.scriptHex });
  }
  return {
    built,
    missing,
    inputs: selected.map((coin) => ({
      transactionId: coin.txid,
      index: coin.index,
      amountSompi: coin.amount,
      sequence: 0n,
      sigOpCount: 1,
      prevSpkVersion: 0,
      prevSpkHex: coin.scriptHex,
      signatureScriptHex: '',
    })),
    outputs,
    payloadHex: '',
    lockTime: 0n,
    fee,
    change,
    buyerIndexes: selected.map((_, index) => index),
    xonlyHex: payer.xonlyHex,
  };
}

function takeCoins(utxos, built) {
  const pool = coinsFrom(utxos, built.scriptHex);
  return built.coins.map((coin) => {
    const at = pool.findIndex((row) => row.amount === coin.amount);
    if (at < 0) fail(`Position ${coin.index + 1} is not locked at the shared script.`);
    return pool.splice(at, 1)[0];
  });
}

function p2pk(key) {
  const hex = bytesToHex(key instanceof Uint8Array ? key : hexToBytes(key));
  return `20${hex}ac`;
}

export function settleSignatureScriptHex(redeem, preimage) {
  const secret = preimage instanceof Uint8Array ? preimage : hexToBytes(preimage);
  if (secret.length !== 32) fail('The secret must be 32 bytes.');
  const satisfier = new Uint8Array(pushData(secret).length + 1);
  satisfier.set(pushData(secret), 0);
  satisfier[satisfier.length - 1] = 0x51;
  return `${bytesToHex(satisfier)}${bytesToHex(pushData(redeem))}`;
}

export function planSettle({ pool, utxos, secretHex }) {
  assertFrozen(pool);
  const built = compilePublicPool(pool);
  const side = outcomeForSecret(secretHex, pool.hashes);
  const chosen = takeCoins(utxos, built);
  const signatureScriptHex = settleSignatureScriptHex(built.redeem, secretHex);
  return {
    built,
    side,
    inputs: chosen.map((coin) => ({
      transactionId: coin.txid,
      index: coin.index,
      amountSompi: coin.amount,
      sequence: 0n,
      sigOpCount: built.parsedSigops,
      prevSpkVersion: 0,
      prevSpkHex: built.scriptHex,
      signatureScriptHex,
    })),
    outputs: built.outputs[side].map((row) => ({
      valueSompi: row.amount,
      scriptVersion: 0,
      scriptHex: p2pk(row.key),
      role: row.role,
      position: row.position,
    })),
    payloadHex: '',
    lockTime: 0n,
    buyerIndexes: [],
    xonlyHex: '',
  };
}

export function refundTailHex(redeem) {
  return `00${bytesToHex(pushData(redeem))}`;
}

export function planRefund({ pool, utxos, position, fromAddress }) {
  assertFrozen(pool);
  const built = compilePublicPool(pool);
  const ordinal = Number(position);
  const coin = built.coins[ordinal];
  if (!coin) fail('That position is not in the frozen list.');
  const ownerHex = bytesToHex(xonlyOf(pool.positions[ordinal].owner, 'An owner address'));
  const payer = payerOf(fromAddress);
  if (payer.xonlyHex !== ownerHex) fail('Connect the owner address named on this position.');
  const row = takeCoins(utxos, { ...built, coins: [coin] })[0];
  const value = coin.amount - built.refundFee;
  return {
    built,
    inputs: [{
      transactionId: row.txid,
      index: row.index,
      amountSompi: coin.amount,
      sequence: REFUND_SEQUENCE,
      sigOpCount: built.parsedSigops,
      prevSpkVersion: 0,
      prevSpkHex: built.scriptHex,
      signatureScriptHex: refundTailHex(built.redeem),
    }],
    outputs: [{
      valueSompi: value,
      scriptVersion: 0,
      scriptHex: `20${ownerHex}ac`,
    }],
    payloadHex: '',
    lockTime: BigInt(pool.deadline_daa),
    buyerIndexes: [],
    p2shCheckSigIndex: 0,
    xonlyHex: ownerHex,
  };
}
