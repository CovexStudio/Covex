import { bytesToHex, hexToBytes } from './redeemer/covenantRedeemer.js';
import { outputScriptForAddress } from './redeemer/spendSighash.js';
import { decodeKaspaAddress, ADDRESS_VERSION } from './multiparty/kaspaAddress.js';
import { minStandardFeeForShape } from '../wallet/core/feeMass.js';
import { restTransaction, signaturesFromWallet, walletTxJson } from './poolBuy.js';
import {
  redeemSeeking, redeemJoined, redeemSeated, redeemAfterMove, redeemHouseAfterClaim,
  p2shScriptHex, p2shAddress, signatureScript, hopWitness, claimWitness,
  decodeTttRedeem, winnerSompi, feeSompi, deadlineDaa, waitingKey,
} from './tttMachine.js';
import { decodeState, liveAmount, PHASE } from './tttPacked.js';
import { refuseTttFunding } from './tttFence.js';

export { restTransaction, signaturesFromWallet, walletTxJson };

const CHANGE_DUST = 10000n;
const P2PK_SIG_LEN = 66n;

function payerOf(address) {
  const { version, payload } = decodeKaspaAddress(address);
  if (version !== ADDRESS_VERSION.PUBKEY) {
    throw new Error('Connect a schnorr Kaspa address.');
  }
  return { scriptHex: `20${bytesToHex(payload)}ac`, xonly: payload };
}

function coinsFrom(utxos) {
  return [...utxos]
    .map((utxo) => ({
      txid: String(utxo.txid || '').toLowerCase(),
      index: Number(utxo.index),
      amount: BigInt(utxo.amountSompi ?? utxo.amount ?? 0),
      scriptHex: String(utxo.scriptHex || '').trim().toLowerCase().replace(/^0x/, ''),
    }))
    .filter((utxo) => utxo.amount > 0n && utxo.txid)
    .sort((a, b) => (a.amount === b.amount ? a.txid.localeCompare(b.txid) : (a.amount > b.amount ? -1 : 1)));
}

function pickCoins(coins, need, extraInputLen = 0n) {
  const selected = [];
  let total = 0n;
  let fee = 0n;
  let change = 0n;
  const quote = (n, withChange) => {
    const inputs = [];
    if (extraInputLen) inputs.push({ sigScriptLen: extraInputLen, sigOps: 1n });
    for (let i = 0; i < n; i += 1) inputs.push({ sigScriptLen: P2PK_SIG_LEN, sigOps: 1n });
    const lens = withChange ? [35n, 34n] : [35n];
    return minStandardFeeForShape(inputs, lens, 0);
  };
  for (const coin of coins) {
    selected.push(coin);
    total += coin.amount;
    fee = quote(selected.length, true);
    change = total - need - fee;
    if (change < 0n) {
      fee = quote(selected.length, false);
      change = total - need - fee;
    }
    if (change < 0n) continue;
    if (change > 0n && change < CHANGE_DUST) {
      fee += change;
      change = 0n;
    }
    if (total >= need + fee) break;
  }
  if (!selected.length || total < need + fee) {
    throw new Error('This wallet needs more KAS for the seat and the network fee.');
  }
  return { selected, fee, change, total };
}

function p2pkInputs(selected, payer) {
  return selected.map((coin) => ({
    transactionId: coin.txid,
    index: coin.index,
    amountSompi: coin.amount,
    sequence: 0n,
    sigOpCount: 1,
    prevSpkVersion: 0,
    prevSpkHex: coin.scriptHex || payer.scriptHex,
    signatureScriptHex: '',
  }));
}

function p2shInput(covenant, sig, lockTime = 0n) {
  return {
    transactionId: covenant.txid,
    index: covenant.index,
    amountSompi: BigInt(covenant.amount),
    sequence: 0n,
    sigOpCount: 1,
    prevSpkVersion: 0,
    prevSpkHex: covenant.scriptHex,
    signatureScriptHex: bytesToHex(sig),
    lockTime,
  };
}

export function planFundSeeking({ utxos, fromAddress, xKey, stakeSompi, nowDaa, rakeSompi = 0n }) {
  refuseTttFunding('planFundSeeking');
  const payer = payerOf(fromAddress);
  const opened = redeemSeeking({
    xKey: xKey || hexToBytes(payer.xonly),
    stakeSompi,
    nowDaa,
    rakeSompi,
  });
  const need = BigInt(stakeSompi) + BigInt(rakeSompi);
  const { selected, fee, change } = pickCoins(coinsFrom(utxos), need);
  const changeScript = outputScriptForAddress(fromAddress);
  const outputs = [{ valueSompi: need, scriptVersion: 0, scriptHex: opened.scriptHex }];
  if (change > 0n) {
    outputs.push({ valueSompi: change, scriptVersion: changeScript.version, scriptHex: changeScript.scriptHex });
  }
  return {
    inputs: p2pkInputs(selected, payer),
    outputs,
    payloadHex: '',
    lockTime: 0n,
    fee,
    change,
    buyerIndexes: selected.map((_, i) => i),
    xonlyHex: bytesToHex(payer.xonly),
    redeem: opened.redeem,
    address: opened.address,
    scriptHex: opened.scriptHex,
    state: opened.state,
  };
}

export function planJoin({ utxos, fromAddress, covenant, redeemHex, oKey, nowDaa }) {
  refuseTttFunding('planJoin');
  const payer = payerOf(fromAddress);
  const current = hexToBytes(redeemHex);
  const joinerKey = oKey || hexToBytes(payer.xonly);
  const joined = redeemJoined(decodeTttRedeem(current).stateBytes, joinerKey, nowDaa);
  const stake = decodeState(joined.state).stakeSompi;
  const sig = signatureScript(current, hopWitness(joined.state));
  const need = stake;
  const { selected, fee, change } = pickCoins(coinsFrom(utxos), need, BigInt(sig.length));
  const changeScript = outputScriptForAddress(fromAddress);
  const outputs = [{
    valueSompi: BigInt(covenant.amount) + need,
    scriptVersion: 0,
    scriptHex: joined.scriptHex,
  }];
  if (change > 0n) {
    outputs.push({ valueSompi: change, scriptVersion: changeScript.version, scriptHex: changeScript.scriptHex });
  }
  return {
    inputs: [p2shInput(covenant, sig), ...p2pkInputs(selected, payer)],
    outputs,
    payloadHex: '',
    lockTime: 0n,
    fee,
    change,
    buyerIndexes: selected.map((_, i) => i + 1),
    xonlyHex: bytesToHex(payer.xonly),
    redeem: joined.redeem,
    address: joined.address,
    scriptHex: joined.scriptHex,
    state: joined.state,
  };
}

export function planSeatHouse({ utxos, fromAddress, covenant, redeemHex, xKey, nowDaa }) {
  refuseTttFunding('planSeatHouse');
  const payer = payerOf(fromAddress);
  const current = hexToBytes(redeemHex);
  const hostKey = xKey || hexToBytes(payer.xonly);
  const seated = redeemSeated(decodeTttRedeem(current).stateBytes, hostKey, nowDaa);
  const stake = decodeState(seated.state).stakeSompi;
  const sig = signatureScript(current, hopWitness(seated.state));
  const need = stake;
  const { selected, fee, change } = pickCoins(coinsFrom(utxos), need, BigInt(sig.length));
  const changeScript = outputScriptForAddress(fromAddress);
  const outputs = [{
    valueSompi: BigInt(covenant.amount) + need,
    scriptVersion: 0,
    scriptHex: seated.scriptHex,
  }];
  if (change > 0n) {
    outputs.push({ valueSompi: change, scriptVersion: changeScript.version, scriptHex: changeScript.scriptHex });
  }
  return {
    inputs: [p2shInput(covenant, sig), ...p2pkInputs(selected, payer)],
    outputs,
    payloadHex: '',
    lockTime: 0n,
    fee,
    change,
    buyerIndexes: selected.map((_, i) => i + 1),
    xonlyHex: bytesToHex(payer.xonly),
    redeem: seated.redeem,
    address: seated.address,
    scriptHex: seated.scriptHex,
    state: seated.state,
  };
}

// Display KAS can lose sompi even for a stake below MAX_SAFE_INTEGER.
// Bind legacy exits to the state in the locking redeem and one exact UTXO.
export async function verifiedGridCoin(match, readUtxos) {
  const { state, stateBytes, redeem } = decodeTttRedeem(match.redeemHex);
  const address = p2shAddress(redeem);
  const scriptHex = p2shScriptHex(redeem);
  const txid = String(match.deployTx || '').toLowerCase();
  if (state.phase !== PHASE.LIVE || !/^[0-9a-f]{64}$/.test(txid)
    || bytesToHex(stateBytes) !== match.stateHex || scriptHex !== match.scriptHex
    || (match.hostP2sh && match.hostP2sh !== address)) {
    throw new Error('The saved grid does not match its lock. Refresh the table before signing.');
  }
  const amount = liveAmount(state);
  const rows = await readUtxos(address, 'mainnet', undefined, { fallback: false });
  const coins = Array.isArray(rows) ? rows.filter(row => row?.txid === txid && row.index === 0) : [];
  const coin = coins[0];
  if (coins.length !== 1 || coin.reorged || coin.isCoinbase || coin.scriptHex !== scriptHex
    || amount <= 0n || coin.amountSompi !== String(amount)) {
    throw new Error('The exact grid output could not be verified. Refresh the table before signing.');
  }
  return { txid, index: 0, amount, scriptHex };
}

function exitState(current, covenant) {
  const decoded = decodeTttRedeem(current);
  const amount = covenant?.amount;
  if (decoded.state.phase !== PHASE.LIVE || liveAmount(decoded.state).toString() !== String(amount)
    || (typeof amount === 'number' && !Number.isSafeInteger(amount))) {
    throw new Error('The grid amount does not match the locked state.');
  }
  if (p2shScriptHex(current) !== covenant.scriptHex) {
    throw new Error('The grid script does not match the locked state.');
  }
  return decoded;
}

export function planMove({ fromAddress, covenant, redeemHex, cell, nowDaa }) {
  const payer = payerOf(fromAddress);
  const current = hexToBytes(redeemHex);
  const moved = redeemAfterMove(exitState(current, covenant).stateBytes, cell, nowDaa);
  const sig = signatureScript(current, hopWitness(moved.applied.state));
  return {
    inputs: [p2shInput(covenant, sig)],
    outputs: [{
      valueSompi: BigInt(covenant.amount),
      scriptVersion: 0,
      scriptHex: moved.scriptHex,
    }],
    payloadHex: '',
    lockTime: 0n,
    fee: 0n,
    change: 0n,
    buyerIndexes: [],
    p2shCheckSigIndex: 0,
    xonlyHex: bytesToHex(payer.xonly),
    redeem: moved.redeem,
    address: moved.address,
    scriptHex: moved.scriptHex,
    state: moved.applied.state,
    applied: moved.applied,
  };
}

export function planClaim({ utxos, fromAddress, covenant, redeemHex, nowDaa }) {
  const payer = payerOf(fromAddress);
  const current = hexToBytes(redeemHex);
  const decoded = exitState(current, covenant);
  const state = decoded.state;
  const house = redeemHouseAfterClaim(decoded.stateBytes, nowDaa);
  const win = winnerSompi(state.stakeSompi);
  const feeAmt = feeSompi(state.stakeSompi);
  const houseAmt = BigInt(state.rakeSompi) + feeAmt;
  const winner = waitingKey(state);
  const sig = signatureScript(current, claimWitness(house.state));
  const { selected, fee, change } = pickCoins(coinsFrom(utxos), 0n, BigInt(sig.length));
  const changeScript = outputScriptForAddress(fromAddress);
  const outputs = [
    { valueSompi: win, scriptVersion: 0, scriptHex: `20${bytesToHex(winner)}ac` },
    { valueSompi: houseAmt, scriptVersion: 0, scriptHex: house.scriptHex },
  ];
  if (change > 0n) {
    outputs.push({ valueSompi: change, scriptVersion: changeScript.version, scriptHex: changeScript.scriptHex });
  }
  const lockTime = deadlineDaa(state);
  return {
    inputs: [p2shInput(covenant, sig, lockTime), ...p2pkInputs(selected, payer)],
    outputs,
    payloadHex: '',
    lockTime,
    fee,
    change,
    buyerIndexes: selected.map((_, i) => i + 1),
    xonlyHex: bytesToHex(payer.xonly),
    redeem: house.redeem,
    address: house.address,
    scriptHex: house.scriptHex,
    state: house.state,
    winnerKey: winner,
    winSompi: win,
    houseSompi: houseAmt,
  };
}

export { p2shAddress, decodeTttRedeem, decodeState, liveAmount };
