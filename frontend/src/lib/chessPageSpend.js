import { bytesToHex, hexToBytes } from './redeemer/covenantRedeemer.js';
import { outputScriptForAddress } from './redeemer/spendSighash.js';
import { decodeKaspaAddress, ADDRESS_VERSION } from './multiparty/kaspaAddress.js';
import { minStandardFeeForShape } from '../wallet/core/feeMass.js';
import { restTransaction, signaturesFromWallet, walletTxJson } from './poolBuy.js';
import {
  redeemChess, p2shScriptHex, p2shAddress, signatureScript,
  redeemSeeking, redeemJoined, redeemRevealed, redeemAfterMove,
  moveWitness, resignWitness, drawWitness, timeoutWitness, joinWitness, revealWitness, refundWitness,
  winnerSompi, feeSompi, drawShareSompi, deadlineDaa, decodeChessRedeem,
  flagOutcome, waitingKey, CHESS_FEE_KEY, colorCommit,
} from './chessMachine.js';
import { decodeState, CLOCK_DAA, resignPackedState } from './chessPacked.js';
import { schnorrXonlyHexFromAddress } from './multiparty/kaspaAddress.js';
import { refuseChessFunding } from './chessFence.js';

export { restTransaction, signaturesFromWallet, walletTxJson, CLOCK_DAA };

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

function pickFanIn(coins, extraInputLen, outputLens) {
  const selected = [...coins];
  if (!selected.length) throw new Error('This wallet needs more KAS for the network fee.');
  const quote = () => {
    const inputs = [{ sigScriptLen: extraInputLen, sigOps: 1n }, ...selected.map(() => ({ sigScriptLen: P2PK_SIG_LEN, sigOps: 1n }))];
    return minStandardFeeForShape(inputs, outputLens, 0);
  };
  let fee = quote();
  const total = selected.reduce((sum, coin) => sum + coin.amount, 0n);
  let change = total - fee;
  if (change < 0n) throw new Error('This wallet needs more KAS for the network fee.');
  if (change > 0n && change < CHANGE_DUST) {
    fee += change;
    change = 0n;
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

export function planFundSeeking({ utxos, fromAddress, whiteKey, feeKey, stakeSompi, nowDaa, colorCommit: commit, clockDaa }) {
  // Owner t15u to t18u: this machine never checks the new state, so no deposit goes in (lib/chessFence.js).
  refuseChessFunding('planFundSeeking');
  const payer = payerOf(fromAddress);
  const opened = redeemSeeking({
    whiteKey: whiteKey || hexToBytes(payer.xonly),
    feeKey: feeKey || CHESS_FEE_KEY,
    stakeSompi,
    nowDaa,
    colorCommit: commit,
    clockDaa,
  });
  const need = BigInt(stakeSompi);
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
    buyerIndexes: [0, 1, 2, 3, 4, 5].slice(0, selected.length),
    xonlyHex: bytesToHex(payer.xonly),
    redeem: opened.redeem,
    address: opened.address,
    scriptHex: opened.scriptHex,
    state: opened.state,
  };
}

export function planJoin({ utxos, fromAddress, covenant, redeemHex, blackKey, nonce, nowDaa }) {
  refuseChessFunding('planJoin');
  const payer = payerOf(fromAddress);
  const current = hexToBytes(redeemHex);
  const joinerKey = blackKey || hexToBytes(payer.xonly);
  const colorNonce = nonce instanceof Uint8Array ? nonce : hexToBytes(nonce);
  const joined = redeemJoined(decodeChessRedeem(current).stateBytes, joinerKey, colorNonce, nowDaa);
  const stake = decodeState(joined.state).stakeSompi;
  const sig = signatureScript(current, joinWitness(joined.state));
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
    inputs: [
      {
        transactionId: covenant.txid,
        index: covenant.index,
        amountSompi: BigInt(covenant.amount),
        sequence: 0n,
        sigOpCount: 1,
        prevSpkVersion: 0,
        prevSpkHex: covenant.scriptHex,
        signatureScriptHex: bytesToHex(sig),
      },
      ...p2pkInputs(selected, payer),
    ],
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
    nonce: colorNonce,
  };
}

export function planReveal({ utxos, fromAddress, covenant, redeemHex, secret, nowDaa }) {
  const payer = payerOf(fromAddress);
  const current = hexToBytes(redeemHex);
  const secretBytes = secret instanceof Uint8Array ? secret : hexToBytes(secret);
  const revealed = redeemRevealed(decodeChessRedeem(current).stateBytes, secretBytes, nowDaa);
  const sig = signatureScript(current, revealWitness(revealed.state));
  const { selected, fee, change } = pickCoins(coinsFrom(utxos), 0n, BigInt(sig.length));
  const changeScript = outputScriptForAddress(fromAddress);
  const outputs = [{
    valueSompi: BigInt(covenant.amount),
    scriptVersion: 0,
    scriptHex: revealed.scriptHex,
  }];
  if (change > 0n) {
    outputs.push({ valueSompi: change, scriptVersion: changeScript.version, scriptHex: changeScript.scriptHex });
  }
  return {
    inputs: [
      {
        transactionId: covenant.txid,
        index: covenant.index,
        amountSompi: BigInt(covenant.amount),
        sequence: 0n,
        sigOpCount: 1,
        prevSpkVersion: 0,
        prevSpkHex: covenant.scriptHex,
        signatureScriptHex: bytesToHex(sig),
      },
      ...p2pkInputs(selected, payer),
    ],
    outputs,
    payloadHex: '',
    lockTime: 0n,
    fee,
    change,
    buyerIndexes: selected.map((_, i) => i + 1),
    p2shCheckSigIndex: 0,
    xonlyHex: bytesToHex(payer.xonly),
    redeem: revealed.redeem,
    address: revealed.address,
    scriptHex: revealed.scriptHex,
    state: revealed.state,
    bit: revealed.bit,
  };
}

export function planMove({ utxos, fromAddress, covenant, redeemHex, uci, nowDaa }) {
  const payer = payerOf(fromAddress);
  const current = hexToBytes(redeemHex);
  const moved = redeemAfterMove(decodeChessRedeem(current).stateBytes, uci, nowDaa);
  const sig = signatureScript(current, moveWitness(moved.applied.state));
  const { selected, fee, change } = pickCoins(coinsFrom(utxos), 0n, BigInt(sig.length));
  const changeScript = outputScriptForAddress(fromAddress);
  const outputs = [{
    valueSompi: BigInt(covenant.amount),
    scriptVersion: 0,
    scriptHex: moved.scriptHex,
  }];
  if (change > 0n) {
    outputs.push({ valueSompi: change, scriptVersion: changeScript.version, scriptHex: changeScript.scriptHex });
  }
  return {
    inputs: [
      {
        transactionId: covenant.txid,
        index: covenant.index,
        amountSompi: BigInt(covenant.amount),
        sequence: 0n,
        sigOpCount: 2,
        prevSpkVersion: 0,
        prevSpkHex: covenant.scriptHex,
        signatureScriptHex: bytesToHex(sig),
      },
      ...p2pkInputs(selected, payer),
    ],
    outputs,
    payloadHex: '',
    lockTime: 0n,
    fee,
    change,
    buyerIndexes: selected.map((_, i) => i + 1),
    p2shCheckSigIndex: 0,
    xonlyHex: bytesToHex(payer.xonly),
    redeem: moved.redeem,
    address: moved.address,
    scriptHex: moved.scriptHex,
    applied: moved.applied,
    state: moved.applied.state,
  };
}

export function planResignHop({ utxos, fromAddress, covenant, redeemHex }) {
  const payer = payerOf(fromAddress);
  const current = hexToBytes(redeemHex);
  const next = resignPackedState(decodeChessRedeem(current).state);
  const opened = { redeem: redeemChess(next), state: next };
  opened.scriptHex = p2shScriptHex(opened.redeem);
  opened.address = p2shAddress(opened.redeem);
  const sig = signatureScript(current, moveWitness(next));
  const { selected, fee, change } = pickCoins(coinsFrom(utxos), 0n, BigInt(sig.length));
  const changeScript = outputScriptForAddress(fromAddress);
  const outputs = [{
    valueSompi: BigInt(covenant.amount),
    scriptVersion: 0,
    scriptHex: opened.scriptHex,
  }];
  if (change > 0n) {
    outputs.push({ valueSompi: change, scriptVersion: changeScript.version, scriptHex: changeScript.scriptHex });
  }
  return {
    inputs: [
      {
        transactionId: covenant.txid,
        index: covenant.index,
        amountSompi: BigInt(covenant.amount),
        sequence: 0n,
        sigOpCount: 1,
        prevSpkVersion: 0,
        prevSpkHex: covenant.scriptHex,
        signatureScriptHex: bytesToHex(sig),
      },
      ...p2pkInputs(selected, payer),
    ],
    outputs,
    payloadHex: '',
    lockTime: 0n,
    fee,
    change,
    buyerIndexes: selected.map((_, i) => i + 1),
    p2shCheckSigIndex: 0,
    xonlyHex: bytesToHex(payer.xonly),
    redeem: opened.redeem,
    address: opened.address,
    scriptHex: opened.scriptHex,
    state: next,
  };
}

export function planPayout({ utxos, fromAddress, covenant, redeemHex, kind, nowDaa, winnerKey, otherKey, fanIn = false }) {
  const payer = payerOf(fromAddress);
  const current = hexToBytes(redeemHex);
  const state = decodeChessRedeem(current).state;
  const stake = state.stakeSompi;
  const win = winnerSompi(stake);
  const feeAmt = feeSompi(stake);
  const share = drawShareSompi(stake);
  const feeKey = state.feeKey;
  const flag = kind === 'timeout' ? flagOutcome(state, nowDaa) : null;
  const timeoutDraw = flag?.kind === 'draw';
  const payDraw = kind === 'draw' || timeoutDraw;
  const settledWinner = kind === 'timeout' && flag?.kind === 'timeout'
    ? waitingKey(state)
    : winnerKey;
  const witness = kind === 'timeout' ? timeoutWitness()
    : kind === 'draw' ? drawWitness()
      : kind === 'refund' ? refundWitness()
        : resignWitness();
  const sig = signatureScript(current, witness);
  const coins = coinsFrom(utxos);
  const { selected, fee, change } = fanIn
    ? pickFanIn(coins, BigInt(sig.length), [34n, 34n, 34n])
    : pickCoins(coins, 0n, BigInt(sig.length));
  const changeScript = outputScriptForAddress(fromAddress);
  const p2pk = (key) => ({ version: 0, scriptHex: `20${bytesToHex(key)}ac` });
  let outputs;
  if (payDraw) {
    outputs = [
      { valueSompi: share, scriptVersion: 0, scriptHex: p2pk(state.whiteKey).scriptHex },
      { valueSompi: share, scriptVersion: 0, scriptHex: p2pk(state.blackKey).scriptHex },
      { valueSompi: feeAmt, scriptVersion: 0, scriptHex: p2pk(feeKey).scriptHex },
    ];
  } else if (kind === 'refund') {
    outputs = [{ valueSompi: stake, scriptVersion: 0, scriptHex: p2pk(state.whiteKey).scriptHex }];
  } else {
    outputs = [
      { valueSompi: win, scriptVersion: 0, scriptHex: p2pk(settledWinner).scriptHex },
      { valueSompi: feeAmt, scriptVersion: 0, scriptHex: p2pk(feeKey).scriptHex },
    ];
  }
  if (change > 0n) {
    outputs.push({ valueSompi: change, scriptVersion: changeScript.version, scriptHex: changeScript.scriptHex });
  }
  const lockTime = kind === 'timeout' ? deadlineDaa({ ...state, lastDaa: state.lastDaa, whiteLeft: state.whiteLeft, blackLeft: state.blackLeft }) : 0n;
  return {
    inputs: [
      {
        transactionId: covenant.txid,
        index: covenant.index,
        amountSompi: BigInt(covenant.amount),
        sequence: 0n,
        sigOpCount: 1,
        prevSpkVersion: 0,
        prevSpkHex: covenant.scriptHex,
        signatureScriptHex: bytesToHex(sig),
        lockTime,
      },
      ...p2pkInputs(selected, payer),
    ],
    outputs,
    payloadHex: '',
    lockTime,
    fee,
    change,
    buyerIndexes: selected.map((_, i) => i + 1),
    p2shCheckSigIndex: (kind === 'resign' || kind === 'refund') ? 0 : undefined,
    xonlyHex: bytesToHex(payer.xonly),
    otherKey,
    nowDaa,
  };
}

export function xonlyFromAddress(address) {
  return schnorrXonlyHexFromAddress(address);
}

/**
 * Keep a signed legal ply on this device. The coin is not broadcast.
 * The next redeem is the lock the following ply spends.
 */
export function rowAfterSignedPly(match, plan, move) {
  const fen = plan?.applied?.fen;
  if (!fen || !plan?.address || !plan?.redeem || !plan?.scriptHex || !plan?.state) {
    throw new Error('that ply did not build the next lock');
  }
  const from = String(move?.from || '');
  const to = String(move?.to || '');
  const san = plan.applied?.move?.san || `${from}${to}`;
  return {
    ...match,
    fen,
    turn: fen.split(' ')[1] === 'b' ? 'b' : 'w',
    moves: [...(match?.moves || []), {
      from,
      to,
      san,
      promotion: move?.promotion || '',
    }],
    redeemHex: bytesToHex(plan.redeem),
    scriptHex: plan.scriptHex,
    hostP2sh: plan.address,
    stateHex: bytesToHex(plan.state),
    nextLock: plan.address,
    localPly: true,
  };
}

export { p2shAddress, decodeChessRedeem, decodeState };
