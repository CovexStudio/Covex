#!/usr/bin/env node
/**
 * After a joiner sits, broadcast the host color reveal from names-hall.
 * Walks the origin coin. Does not print secrets.
 */
import { homePath } from './operator-paths.mjs';
import { readFileSync } from 'node:fs';
import { schnorr } from '@noble/curves/secp256k1';
import { hexToBytes, bytesToHex } from '../src/lib/redeemer/covenantRedeemer.js';
import { calcTxSighashHex } from '../src/lib/redeemer/spendSighash.js';
import { restTransaction } from '../src/lib/poolBuy.js';
import { broadcastTransaction } from '../src/wallet/core/broadcast.js';
import { planReveal } from '../src/lib/chessPageSpend.js';
import { walkChessMatch } from '../src/lib/chessLiveWalk.js';

const API = 'https://covex.studio/api';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';
const META = homePath('.kaspa-wallets/studio-board-grid.meta.json');
const SECRET = homePath('.kaspa-wallets/studio-board-grid.secret');
const HOST_PATH = homePath('.kaspa-wallets/names-hall.json');
const DEADLINE_MS = 6 * 60 * 60 * 1000;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function getJson(url) {
  const res = await fetch(url, { headers: { 'User-Agent': UA, Accept: 'application/json' } });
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
    const d = await getJson(`${API}/status`);
    const n = Number(d?.node_sync?.mainnet?.tip_daa);
    if (Number.isFinite(n) && n > 0) return n;
  } catch { /* public */ }
  const info = await getJson('https://api.kaspa.org/info/blockdag');
  return Number(info.virtualDaaScore);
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

async function walk(meta) {
  return walkChessMatch({
    originTxId: meta.chess.txid,
    originAddress: meta.chess.address,
    originRedeemHex: meta.chess.redeemHex,
    fetchUtxos: utxos,
    fetchTxs: async (address) => getJson(`https://api.kaspa.org/addresses/${encodeURIComponent(address)}/full-transactions?limit=12`),
  });
}

async function main() {
  const hostRow = JSON.parse(readFileSync(HOST_PATH, 'utf8'));
  const host = {
    address: hostRow.addresses.mainnet,
    xonly: hostRow.keys.xonly_public_key_hex,
    priv: hostRow.keys.private_key_hex,
  };
  const meta = JSON.parse(readFileSync(META, 'utf8'));
  const secretHex = readFileSync(SECRET, 'utf8').trim().split(/\s+/)[0];
  if (!meta.chess?.txid || !/^[0-9a-f]{64}$/.test(secretHex)) throw new Error('missing chess kit');
  const started = Date.now();
  while (Date.now() - started < DEADLINE_MS) {
    const row = await walk(meta);
    if (!row) {
      await sleep(8000);
      continue;
    }
    if (row.status === 'live' || row.status === 'white_win' || row.status === 'black_win' || row.status === 'draw') {
      console.log('chess-already', row.status);
      return;
    }
    if (row.status !== 'color' || !row.redeemHex) {
      await sleep(8000);
      continue;
    }
    const live = await utxos(row.hostP2sh);
    const coin = live.find((u) => u.txid === row.deployTx) || live[0];
    if (!coin) {
      await sleep(4000);
      continue;
    }
    const daa = await tipDaa();
    const plan = planReveal({
      utxos: await utxos(host.address),
      fromAddress: host.address,
      covenant: {
        txid: coin.txid,
        index: coin.index,
        amount: coin.amountSompi,
        scriptHex: coin.scriptHex || row.scriptHex,
      },
      redeemHex: row.redeemHex,
      secret: secretHex,
      nowDaa: daa,
    });
    const id = await broadcastTransaction(signPlan(plan, host.priv));
    console.log('chess-revealed', id);
    return;
  }
  throw new Error('reveal watch timed out');
}

main().catch((err) => {
  console.error(err?.message || err);
  process.exit(1);
});
