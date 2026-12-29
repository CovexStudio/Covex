// Play one even-stake Kaspa chess game from the two gauntlet seats, through payout.
// Does not print secrets.

import { homePath } from './operator-paths.mjs';
import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { schnorr } from '@noble/curves/secp256k1';
import { hexToBytes, bytesToHex } from '../src/lib/redeemer/covenantRedeemer.js';
import { calcTxSighashHex } from '../src/lib/redeemer/spendSighash.js';
import { restTransaction } from '../src/lib/poolBuy.js';
import { broadcastTransaction } from '../src/wallet/core/broadcast.js';
import {
  planFundSeeking, planJoin, planReveal, planMove, planPayout,
} from '../src/lib/chessPageSpend.js';
import { colorCommit, decodeState, PHASE, positionOutcome } from '../src/lib/chessPacked.js';
import { hopSpkWrap, redeemChess, p2shScriptHex, p2shAddress } from '../src/lib/chessMachine.js';
import { planSendTransaction, signSendTransaction } from '../src/wallet/core/sendTx.js';
import { MAINNET_TREASURY_ADDRESS } from '../src/config/treasury.js';

const STAKE = 20000000n;
const UA = { 'User-Agent': 'Mozilla/5.0 CovexChess' };
const SAVE = '/tmp/chess-live-game.json';
const LIVE_STATE = '/tmp/chess-live-state.hex';

function loadSeat(name) {
  const row = JSON.parse(readFileSync(homePath(`.kaspa-wallets/${name}`), 'utf8'));
  const address = row.addresses.mainnet;
  return {
    address,
    xonly: row.keys.xonly_public_key_hex,
    priv: row.keys.private_key_hex,
  };
}

async function getJson(url) {
  const res = await fetch(url, { headers: UA });
  if (!res.ok) throw new Error(`${res.status} ${url}`);
  return res.json();
}

async function utxos(address) {
  const rows = await getJson(`https://api.kaspa.org/addresses/${encodeURIComponent(address)}/utxos`);
  return (rows || []).map((row) => ({
    txid: String(row.outpoint.transactionId).toLowerCase(),
    index: Number(row.outpoint.index),
    amountSompi: BigInt(row.utxoEntry.amount),
    scriptHex: String(row.utxoEntry.scriptPublicKey?.scriptPublicKey || '').toLowerCase().replace(/^0x/, ''),
  }));
}

async function tipDaa() {
  try {
    const d = await getJson('https://covex.studio/api/status');
    const n = Number(d?.node_sync?.mainnet?.tip_daa);
    if (Number.isFinite(n) && n > 0) return n;
  } catch { /* public */ }
  const info = await getJson('https://api.kaspa.org/info/blockdag');
  return Number(info.virtualDaaScore || info.virtualParentHashes?.length);
}

function signPlan(plan, privHex) {
  const priv = hexToBytes(privHex);
  const indexes = [...new Set([
    ...(plan.buyerIndexes || []),
    ...(plan.p2shCheckSigIndex == null ? [] : [plan.p2shCheckSigIndex]),
  ].map((i) => Number(i)))];
  const signatures = indexes.map((index) => {
    const digest = calcTxSighashHex({
      version: 0,
      inputs: plan.inputs,
      outputs: plan.outputs,
      lockTime: plan.lockTime || 0n,
      payloadHex: plan.payloadHex || '',
      inputIndex: index,
    });
    return { index, signature_hex: bytesToHex(schnorr.sign(hexToBytes(digest), priv)) };
  });
  return restTransaction(plan, signatures);
}

async function send(plan, privHex, label) {
  console.log(
    label,
    'outputs',
    plan.outputs.length,
    'out0',
    plan.outputs[0].valueSompi.toString(),
    plan.outputs[0].scriptHex.slice(0, 10),
    'fee',
    plan.fee?.toString?.() || plan.fee,
  );
  if (plan.redeem) {
    const wrap = bytesToHex(hopSpkWrap(plan.redeem));
    const expectSpk = `0000${plan.scriptHex}`;
    if (wrap !== expectSpk) console.log(label, 'spk-mismatch', wrap.slice(0, 20), expectSpk.slice(0, 20));
  }
  const rest = signPlan(plan, privHex);
  const id = await broadcastTransaction(rest);
  console.log(label, id);
  return id;
}

function totalSompi(list) {
  return list.reduce((sum, row) => sum + row.amountSompi, 0n);
}

async function topUpHost(host, guest) {
  const hostList = await utxos(host.address);
  const hostTotal = totalSompi(hostList);
  const want = STAKE + 12_000_000n;
  console.log('host-balance', Number(hostTotal) / 1e8);
  if (hostTotal >= want) return;
  const sendAmt = want - hostTotal;
  console.log('topup-kas', Number(sendAmt) / 1e8);
  const guestList = await utxos(guest.address);
  const built = planSendTransaction({
    utxos: guestList.map((row) => ({ txid: row.txid, index: row.index, amountSompi: row.amountSompi.toString() })),
    toAddress: host.address,
    amountSompi: sendAmt.toString(),
    changeAddress: guest.address,
    senderXonlyHex: guest.xonly,
  });
  const signed = signSendTransaction(built, hexToBytes(guest.priv), {
    network: 'mainnet',
    amountSompi: sendAmt,
    feeSompi: built.feeSompi,
    toAddress: host.address,
    changeAddress: guest.address,
  });
  const id = await broadcastTransaction(signed.restTransaction);
  console.log('topup', id);
  await waitUtxo(host.address, (list) => list.some((row) => row.txid === id));
}

function saveGame(row) {
  const { secret: _secret, ...rest } = row;
  void _secret;
  writeFileSync(SAVE, JSON.stringify({
    ...row,
    secret: row.secret ? bytesToHex(row.secret) : undefined,
    nonce: row.nonce ? bytesToHex(row.nonce) : undefined,
  }, null, 2));
  chmodSync(SAVE, 0o600);
}

async function waitUtxo(address, pred, tries = 20) {
  for (let i = 0; i < tries; i += 1) {
    const list = await utxos(address);
    if (pred(list)) return list;
    await new Promise((r) => setTimeout(r, 2500));
  }
  throw new Error(`utxo wait failed for ${address.slice(0, 18)}`);
}

const SCHOLAR = {
  w: ['e2e4', 'd1h5', 'f1c4', 'h5f7'],
  b: ['e7e5', 'b8c6', 'g8f6'],
};

async function main() {
  const host = loadSeat('gauntlet-seat-a.json');
  const guest = loadSeat('gauntlet-seat-b.json');
  console.log('host', host.address);
  console.log('guest', guest.address);
  const treasuryStart = totalSompi(await utxos(MAINNET_TREASURY_ADDRESS));
  console.log('treasury-start', Number(treasuryStart) / 1e8);

  let white;
  let black;
  let redeemHex;
  let scriptHex;
  let address;
  let txid;
  let amount = STAKE * 2n;
  let state;
  let resumed = false;

  if (existsSync(LIVE_STATE)) {
    state = hexToBytes(readFileSync(LIVE_STATE, 'utf8').trim());
    const rec = redeemChess(state);
    const live = decodeState(state);
    if (live.phase === PHASE.LIVE) {
      address = p2shAddress(rec);
      scriptHex = p2shScriptHex(rec);
      redeemHex = bytesToHex(rec);
      const locked = await utxos(address);
      const coin = locked.find((row) => row.amountSompi === amount);
      if (coin && (!coin.scriptHex || coin.scriptHex === scriptHex)) {
        txid = coin.txid;
        white = host;
        black = guest;
        resumed = true;
        console.log('resume', txid, 'phase', live.phase, 'lastDaa', live.lastDaa.toString());
      } else if (coin) {
        console.log('resume-script-mismatch', coin.scriptHex.slice(0, 14), scriptHex.slice(0, 14));
      }
    }
  }

  if (!resumed) {
  await topUpHost(host, guest);
  const daa0 = await tipDaa();
  console.log('daa', daa0);

  const secret = crypto.getRandomValues(new Uint8Array(32));
  const nonce = crypto.getRandomValues(new Uint8Array(32));

  let hostCoins = await utxos(host.address);
  const open = planFundSeeking({
    utxos: hostCoins,
    fromAddress: host.address,
    whiteKey: hexToBytes(host.xonly),
    stakeSompi: STAKE,
    nowDaa: daa0,
    colorCommit: colorCommit(secret),
  });
  const openId = await send(open, host.priv, 'open');
  saveGame({
    secret,
    nonce,
    openId,
    address: open.address,
    scriptHex: open.scriptHex,
    redeemHex: bytesToHex(open.redeem),
  });
  await waitUtxo(open.address, (list) => list.some((u) => u.txid === openId));

  const guestCoins = await utxos(guest.address);
  const join = planJoin({
    utxos: guestCoins,
    fromAddress: guest.address,
    covenant: { txid: openId, index: 0, amount: STAKE, scriptHex: open.scriptHex },
    redeemHex: bytesToHex(open.redeem),
    blackKey: hexToBytes(guest.xonly),
    nonce,
    nowDaa: await tipDaa(),
  });
  const joinId = await send(join, guest.priv, 'join');
  await waitUtxo(join.address, (list) => list.some((u) => u.txid === joinId));

  hostCoins = await utxos(host.address);
  const reveal = planReveal({
    utxos: hostCoins,
    fromAddress: host.address,
    covenant: { txid: joinId, index: 0, amount: STAKE * 2n, scriptHex: join.scriptHex },
    redeemHex: bytesToHex(join.redeem),
    secret,
    nowDaa: await tipDaa(),
  });
  const revealId = await send(reveal, host.priv, 'reveal');
  await waitUtxo(reveal.address, (list) => list.some((u) => u.txid === revealId));

  const live = decodeState(reveal.state);
  console.log('phase', live.phase, 'bit', reveal.bit, 'whiteIsHost', reveal.bit === 0);
  if (live.phase !== PHASE.LIVE) throw new Error('reveal did not reach LIVE');
  white = reveal.bit === 0 ? host : guest;
  black = reveal.bit === 0 ? guest : host;
  redeemHex = bytesToHex(reveal.redeem);
  scriptHex = reveal.scriptHex;
  address = reveal.address;
  txid = revealId;
  amount = STAKE * 2n;
  state = reveal.state;
  writeFileSync(LIVE_STATE, bytesToHex(state));
  chmodSync(LIVE_STATE, 0o600);
  }

  const plies = [];
  const alreadyMate = state && positionOutcome(decodeState(state)).kind === 'mate';
  if (!alreadyMate) {
    for (let i = 0; i < SCHOLAR.w.length; i += 1) {
      plies.push({ who: white, uci: SCHOLAR.w[i], label: `w${i + 1}` });
      if (SCHOLAR.b[i]) plies.push({ who: black, uci: SCHOLAR.b[i], label: `b${i + 1}` });
    }
  } else {
    console.log('resume-mate');
  }

  for (const ply of plies) {
    const coins = await utxos(ply.who.address);
    const plan = planMove({
      utxos: coins,
      fromAddress: ply.who.address,
      covenant: { txid, index: 0, amount, scriptHex },
      redeemHex,
      uci: ply.uci,
      nowDaa: await tipDaa(),
    });
    txid = await send(plan, ply.who.priv, `${ply.label} ${ply.uci} ${plan.applied.move.san}`);
    await waitUtxo(plan.address, (list) => list.some((u) => u.txid === txid));
    redeemHex = bytesToHex(plan.redeem);
    scriptHex = plan.scriptHex;
    address = plan.address;
    state = plan.state;
    amount = STAKE * 2n;
    writeFileSync(LIVE_STATE, bytesToHex(state));
    chmodSync(LIVE_STATE, 0o600);
    if (plan.applied.checkmate) {
      console.log('mate', plan.applied.winner);
      break;
    }
  }

  const winner = white;
  const feePayer = guest;
  let winCoins = await utxos(feePayer.address);
  while (winCoins.length < 8) {
    const big = [...winCoins].sort((a, b) => (a.amountSompi > b.amountSompi ? -1 : 1))[0];
    if (!big || big.amountSompi < 6_000_000n) break;
    const half = big.amountSompi / 2n;
    const built = planSendTransaction({
      utxos: [{ txid: big.txid, index: big.index, amountSompi: big.amountSompi.toString() }],
      toAddress: feePayer.address,
      amountSompi: half.toString(),
      changeAddress: feePayer.address,
      senderXonlyHex: feePayer.xonly,
    });
    const signed = signSendTransaction(built, hexToBytes(feePayer.priv), {
      network: 'mainnet',
      amountSompi: half,
      feeSompi: built.feeSompi,
      toAddress: feePayer.address,
      changeAddress: feePayer.address,
    });
    const splitId = await broadcastTransaction(signed.restTransaction);
    console.log('split', Number(half) / 1e8, splitId);
    await waitUtxo(feePayer.address, (list) => list.some((row) => row.txid === splitId));
    winCoins = await utxos(feePayer.address);
  }
  console.log('fan-in-coins', winCoins.length);
  const claim = planPayout({
    utxos: winCoins,
    fromAddress: feePayer.address,
    covenant: { txid, index: 0, amount, scriptHex },
    redeemHex,
    kind: 'timeout',
    nowDaa: await tipDaa(),
    winnerKey: decodeState(state).whiteKey,
    fanIn: true,
  });
  const ins = claim.inputs.map((row) => BigInt(row.amountSompi));
  const outs = claim.outputs.map((row) => BigInt(row.valueSompi));
  const C = 10n ** 12n;
  const harm = outs.reduce((sum, v) => sum + C / v, 0n);
  const inSum = ins.reduce((sum, v) => sum + v, 0n);
  const inTerm = (BigInt(ins.length) * BigInt(ins.length) * C) / inSum;
  const mass = harm > inTerm ? harm - inTerm : 0n;
  console.log('claim-inputs', claim.inputs.length, 'lockTime', claim.lockTime.toString(), 'sig', claim.inputs[0].signatureScriptHex.length / 2, 'storage-mass', mass.toString());
  const claimId = await send(claim, feePayer.priv, 'claim-win');
  console.log('payout', claimId);
  console.log('table', address);
  const treasuryEnd = totalSompi(await utxos(MAINNET_TREASURY_ADDRESS));
  console.log('treasury-end', Number(treasuryEnd) / 1e8);
  console.log('fee-rake', Number(treasuryEnd - treasuryStart) / 1e8);
  console.log('DONE');
}

main().catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});
