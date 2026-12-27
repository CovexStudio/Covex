// gamePlay.js - every covenant game action through the player's own Covex Wallet.
//
// The chain decides everything. This module only:
//   1. asks a backend prepare route for the UNSIGNED version 1 transaction,
//   2. adds the player's own coin(s) for the deposit and the network fee, with change back,
//   3. hands the exact transaction to the wallet (signPskt), which shows it and signs,
//   4. asks POST /covenant/broadcast with check_only, so the server's engine replays the
//      signed transaction against node-sourced coins before anything is sent,
//   5. sends only when the player taps Send after an engine Accepted.
// It never holds a key, never signs and never decides an outcome; the script does.

import { RECEIPT_VALUE_SOMPI } from './eventReceipt.js';
import { safeUint } from './exactUint.js';
import { invalidatedCoin, pendingCoin } from './redeemer/coinStatus.js';
import { walletRequestFromPlan, broadcastBodyFromSigned } from './redeemer/v1PlanSigning.js';
import { assertStorageMass } from './storageMass.js';
import { previewSignPskt } from '../wallet/ext/signPskt.js';
import { expectedP2shScriptHex, hexToBytes, bytesToHex } from './redeemer/covenantRedeemer.js';
import { blake2b } from '@noble/hashes/blake2b';
import { schnorr } from '@noble/curves/secp256k1';
import { pendingChain } from '../wallet/core/pendingChain.js';
import { affirmativeCheck, requestJson, submitCovenantSpend } from './submitCovenantSpend.js';
import { commitOfSecret, joinerIsFirst, randomHex32 } from './commitReveal.js';

// s1: a covenant spend that carries the player's own fee or deposit coin (join, move,
// resign, timeout) is enabled only after the join flow passes the engine tests AND the server's
// engine accept gate replays a signed join. Until then those buttons explain why they wait.
// One step rollback: set this back to false and publish.
export const GAME_FUNDING_INPUTS = true; // t22s1 conditions met 2026-11-25T16:50Z: engine tests and replay2 gate check (join, cancel accepted, tampered refused)

// A funded game must always be able to leave: cancel and refund are version 1 covenant spends,
// and the server engine gate replays those correctly only after WV1 CLAIM 2 (replay2 with
// compute budgets). Until then Create builds and shows the transaction but does not ask the
// wallet to fund it. One step rollback either way: this constant.
export const GAME_CREATE_SIGNING = true;
export const CREATE_WAIT_REASON = 'Funding opens once the server engine can also check a cancel and a refund, so your coin can always come back. The covenant above is built and checked; nothing was signed.';

// 0.025 KAS. The node refused 0.002 KAS for a create (it asked 0.0122 KAS, mainnet 2026-11-25), so
// this is the floor for covenant-paid steps, still inside every template's 0.05 KAS FEE_CAP.
export const NETWORK_FEE_SOMPI = 2500000;
export const TIC_FORFEIT_FEE_SOMPI = 2500000;
// rusty-kaspa 2.1.0 consensus/core/src/mass/{units,mod}.rs.
// Version 1 charges the committed budget, never an additional v0 sigop.
export const FEE_SOMPI_PER_GRAM = 100;
export const MASS_PER_BUDGET_UNIT = 100;
export const FEE_COIN_MIN_SOMPI = 20000000;

function amountOf(value, field = 'Amount') {
  if ((typeof value === 'number' && !Number.isSafeInteger(value)) ||
      !['number', 'bigint', 'string'].includes(typeof value) || !/^\d+$/.test(String(value)) ||
      BigInt(value) > 0xffffffffffffffffn) throw new Error(`${field} must be an exact unsigned amount in sompi.`);
  return BigInt(value);
}
function exactNumber(value) {
  const n = Number(amountOf(value));
  if (!Number.isSafeInteger(n)) throw new Error('This amount exceeds the exact range of this game API. Choose a smaller coin.');
  return n;
}
function outputIndex(value) {
  const index = safeUint(value);
  if (index === null || index > 0xffffffff) throw new Error('The node returned an invalid coin index.');
  return index;
}
function checkedBudget(value) {
  const budget = safeUint(value);
  if (budget === null || budget > 65535) throw new Error('Invalid compute budget.');
  return budget;
}
function restInteger(value) {
  const n = amountOf(value ?? 0);
  return n <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(n) : n.toString();
}
function hexSize(value) {
  const raw = String(value ?? '');
  if (raw.length % 2 || /[^a-f0-9]/i.test(raw)) throw new Error('The plan contains an invalid hex field. Rebuild the transaction.');
  return raw.length / 2;
}

export function relayMass(plan, { extraInputs = 0, extraOutputs = 0 } = {}) {
  let size = 94 + hexSize(plan?.payload_hex);
  let compute = 0;
  const input = (bytes, budget) => {
    const b = checkedBudget(budget);
    size += 54 + bytes;
    compute += MASS_PER_BUDGET_UNIT * b;
  };
  const output = (bytes, bound) => {
    size += 18 + bytes + (bound ? 34 : 0);
    compute += (2 + bytes) * 10;
  };
  for (const i of plan?.inputs || []) input(hexSize(i.signature_script_hex), i.compute_budget ?? 0);
  for (const o of plan?.outputs || []) output(hexSize(o.script_public_key_hex), o.covenant);
  const nIn = exactNumber(extraInputs);
  const nOut = exactNumber(extraOutputs);
  if (nIn > 65535 || nOut > 65535) throw new Error('Invalid transaction shape.');
  for (let i = 0; i < nIn; i++) input(66, plan?.funding_input_compute_budget ?? 11);
  for (let i = 0; i < nOut; i++) output(34, false);
  return Math.max(size + compute, size * 2);
}

export function estimateSpendFee(plan, { extraInputs = 0, extraOutputs = 1 } = {}) {
  const mass = BigInt(relayMass(plan, { extraInputs, extraOutputs }));
  // 15 percent construction margin rounded up to 0.001 KAS.
  const fee = ((mass * BigInt(FEE_SOMPI_PER_GRAM) * 115n + 9999999n) / 10000000n) * 100000n;
  return Math.max(NETWORK_FEE_SOMPI, exactNumber(fee));
}
const NATIVE_SUBNETWORK = '00'.repeat(20);
const HEX32 = /^[0-9a-f]{64}$/;
const UNIT = 1000000; // tic_match amount unit (0.01 KAS)

export function p2pkScript(xonly) {
  const k = String(xonly || '').toLowerCase();
  if (!HEX32.test(k)) throw new Error('A wallet key is 32 bytes of hex.');
  return `20${k}ac`;
}

/** Normalise GET /address/{addr}/utxos rows to coins this wallet can sign (pay to its key). */
export function walletCoins(rows, xonly) {
  const script = p2pkScript(xonly);
  const out = [];
  const seen = new Map();
  for (const r of Array.isArray(rows) ? rows : []) {
    const e = r?.utxoEntry || r?.entry || {};
    const spk = e.scriptPublicKey?.scriptPublicKey ?? e.scriptPublicKey;
    const id = r?.outpoint?.transactionId;
    if (typeof id !== 'string' || !HEX32.test(id.toLowerCase())) continue;
    const txid = id.toLowerCase();
    const index = outputIndex(r.outpoint.index);
    const key = txid + ':' + index;
    const daa = e.blockDaaScore == null ? 0 : safeUint(e.blockDaaScore);
    const eligible = typeof spk === 'string' && spk.toLowerCase() === script &&
      !e.isCoinbase && !e.covenantId && !e.covenant_id &&
      !invalidatedCoin(r) && !invalidatedCoin(e) && !pendingCoin(r) && !pendingCoin(e) &&
      safeUint(e.scriptPublicKey?.version ?? 0) === 0 && (e.blockDaaScore == null || daa > 0);
    const coin = eligible ? {txid, index, amount: amountOf(e.amount), daa: String(daa), address:r.address || null} : null;
    // Keep an ineligible observation too. A conflicting row must not become
    // spendable simply because of the order the index returned it in.
    if (seen.has(key)) {
      const prior = seen.get(key);
      if (prior?.amount !== coin?.amount || prior?.daa !== coin?.daa || prior?.address !== coin?.address) {
        throw new Error('Conflicting wallet coin details. Refresh the wallet before continuing.');
      }
      continue;
    }
    seen.set(key, coin);
    if (coin?.amount > 0n) out.push(coin);
  }
  return out.sort((a, b) => (a.amount < b.amount ? -1 : a.amount > b.amount ? 1 : 0));
}

export async function fetchWalletCoins(address, xonly, fetchImpl = globalThis.fetch, signal) {
  if (!/^kaspa:/i.test(address)) throw new Error('Connect a Kaspa mainnet address.');
  const res = await requestJson(`/address/${encodeURIComponent(address)}/utxos`, { headers: { accept: 'application/json' }, cache: 'no-store' }, { fetchImpl, signal });
  if (!res.ok || !Array.isArray(res.body)) throw new Error('The index did not return your coins. Try again in a moment.');
  // The covenant replay gate requires node-sourced UTXOs. Exclude spent
  // inputs immediately and only use change once it appears in the index.
  const indexed = walletCoins(res.body, xonly).filter(c => c.daa !== '0');
  return pendingChain.merge(p2pkScript(xonly), indexed, { includePending: false });
}

/** The smallest coin worth at least `need` sompi, or null. `exact` asks for that value only. */
export function pickCoin(coins, need, { exact = false, skip = [] } = {}) {
  const n = BigInt(need);
  const taken = new Set(skip.map((c) => `${c.txid}:${c.index}`));
  return coins.find((c) => !taken.has(`${c.txid}:${c.index}`) && (exact ? c.amount === n : c.amount >= n)) || null;
}

// A pay to key funding input in a version 1 spend: sigOpCount 0 and its own compute budget
// (the prepare routes publish funding_input_compute_budget, 11 today); the gate and node refuse sigOpCount 1.
export const FUNDING_INPUT_COMPUTE_BUDGET = 11;

function coinInput(c, xonly, budget = FUNDING_INPUT_COMPUTE_BUDGET) {
  const b = checkedBudget(budget);
  if (!b) throw new Error('A funding input needs a positive compute budget.');
  return {
    transactionId: c.txid,
    index: outputIndex(c.index),
    sequence: '0',
    sigOpCount: 0,
    computeBudget: b,
    signatureScript: '',
    utxo: { address: c.address, amount: amountOf(c.amount).toString(), scriptPublicKey: `0000${p2pkScript(xonly)}`, blockDaaScore: c.daa, isCoinbase: false, covenantId: null },
  };
}

/** The genesis payload the backend commits to: aa 20 blake2b256(redeem) redeem. */
export function genesisPayloadHex(redeemHex) {
  const redeem = hexToBytes(String(redeemHex).toLowerCase());
  return `aa20${bytesToHex(blake2b(redeem, { dkLen: 32 }))}${bytesToHex(redeem)}`;
}

/** prepare-create body funding block for one wallet coin. */
/**
 * v9: the network fee a create needs. A game of an event with an enforced creator fee
 * also spends the event listing coin, whose signature script carries the game code, so the create is
 * much larger than a plain genesis. Same relay rule as estimateSpendFee (100 sompi per gram of
 * max(compute mass, 2 x size), 15 percent margin), never below NETWORK_FEE_SOMPI.
 */
export function createFeeSompi(prep) {
  const sp = prep?.listing_spawn;
  return estimateSpendFee({
    payload_hex: genesisPayloadHex(prep?.redeem_hex || ''),
    inputs: sp ? [{ signature_script_hex: sp.signature_script_hex, compute_budget: sp.compute_budget ?? 1 }] : [],
    outputs: Array.from({ length: sp ? 2 : 1 }, () => ({ script_public_key_hex: '00'.repeat(35), covenant: true })),
    funding_input_compute_budget: prep?.plan?.funding_input_compute_budget ?? prep?.funding_input_compute_budget,
  }, { extraInputs: 1 });
}

export function fundingFor(coin, stakeSompi, xonly, networkFee = NETWORK_FEE_SOMPI) {
  const change = amountOf(coin.amount) - amountOf(stakeSompi) - amountOf(networkFee);
  if (change < 0n) throw new Error('This coin does not cover the amount plus the network fee.');
  return {
    outpoint_hex: coin.txid, outpoint_index: outputIndex(coin.index),
    input_amount: exactNumber(coin.amount), stake_sompi: exactNumber(stakeSompi), change_sompi: exactNumber(change),
    spender_script_hex: p2pkScript(xonly), block_daa_score: exactNumber(coin.daa),
  };
}

/**
 * The wallet request for a create (version 1 genesis). The transaction is rebuilt here and its
 * sighash must equal the one the backend's engine computed; any difference is refused, so the
 * wallet never signs a transaction the server did not build the covenant id for.
 */
/** KIP-20 genesis covenant id: blake2b-256 keyed "CovenantID" over the authorizing outpoint and its authorized outputs. */
export function genesisCovenantId(txid, index, outs) {
  const u32 = (n) => { const b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, outputIndex(n), true); return b; };
  const u64 = (n) => { const b = new Uint8Array(8); new DataView(b.buffer).setBigUint64(0, amountOf(n), true); return b; };
  const parts = [hexToBytes(String(txid)), u32(index), u64(outs.length)];
  for (const [i, v, spk] of outs) { const sb = hexToBytes(String(spk)); parts.push(u32(i), u64(v), new Uint8Array([0, 0]), u64(sb.length), sb); }
  const all = new Uint8Array(parts.reduce((n, x) => n + x.length, 0));
  let o = 0; for (const x of parts) { all.set(x, o); o += x.length; }
  return bytesToHex(blake2b(all, { dkLen: 32, key: new TextEncoder().encode('CovenantID') }));
}

export function genesisRequest(prep, coin, xonly, { game, review = null, massHint = '' } = {}) {
  const plan = prep?.plan;
  if (!plan?.success || !HEX32.test(String(plan.covenant_id || ''))) throw new Error(plan?.reason || 'The server did not build the funding transaction.');
  const f = prep.funding;
  const gameSpk = expectedP2shScriptHex(hexToBytes(prep.redeem_hex));
  const outputs = [{ value: String(f.stake_sompi), scriptPublicKey: `0000${gameSpk}`, covenant: { authorizingInput: 0, covenantId: plan.covenant_id } }];
  const inputs = [coinInput(coin, xonly, plan.funding_input_compute_budget ?? prep.funding_input_compute_budget)];
  // v8: every game of an event spends the event's open listing coin (input 1, keyless spawn) and
  // returns it unchanged (output 1). That is Kaspa's proof the game belongs to the event, and it
  // stops working the moment the event creator closes the event.
  const sp = prep.listing_spawn;
  if (sp) {
    const lspk = expectedP2shScriptHex(hexToBytes(String(sp.redeem_hex)));
    if (!HEX32.test(String(sp.covenant_id || '')) || String(sp.successor?.script_public_key_hex || '').toLowerCase() !== lspk || String(sp.successor?.value_sompi) !== String(sp.value_sompi)) {
      throw new Error('The event listing input does not return the listing coin unchanged. Nothing was signed.');
    }
    inputs.push({ transactionId: sp.outpoint.transaction_id, index: outputIndex(sp.outpoint.index), sequence: '0', sigOpCount: 0, computeBudget: checkedBudget(sp.compute_budget ?? 1), signatureScript: '',
      utxo: { address: null, amount: String(sp.value_sompi), scriptPublicKey: `0000${lspk}`, blockDaaScore: '0', isCoinbase: false, covenantId: sp.covenant_id } });
    outputs.push({ value: String(sp.value_sompi), scriptPublicKey: `0000${lspk}`, covenant: { authorizingInput: 1, covenantId: sp.covenant_id } });
  }
  if (Number(f.change_sompi) > 0) outputs.push({ value: String(f.change_sompi), scriptPublicKey: `0000${p2pkScript(xonly)}` });
  const tx = { version: 1, inputs, outputs, subnetworkId: NATIVE_SUBNETWORK, lockTime: '0', gas: '0', payload: genesisPayloadHex(prep.redeem_hex) };
  // review: a site may name the coins of a create apart (review.args) and leave out the fee line
  // (review.feeBps null) when the fee is not taken in this step.
  const feeBps = review && 'feeBps' in review ? review.feeBps : prep.fee_bps;
  const options = { signInputs: [{ index: 0, sighashType: 1 }], covexReview: { entry: 'create', game: String(game || prep.kind || ''), covenantId: plan.covenant_id, ...(feeBps != null ? { feeBps: Number(feeBps) } : {}), ...(Array.isArray(review?.args) && review.args.length ? { args: review.args } : {}) } };
  // KIP-9: refuse before signing what the node would refuse for its storage mass.
  pendingChain.assertAvailable(tx.inputs);
  assertStorageMass(tx, { what: 'Opening this game', hint: massHint });
  const txJsonString = JSON.stringify(tx);
  if (sp) {
    // The engine planned the one input shape; with the listing input the sighash differs, so the
    // game's covenant id is recomputed here from the coin and output 0 instead.
    if (genesisCovenantId(coin.txid, coin.index, [[0, f.stake_sompi, gameSpk]]) !== String(plan.covenant_id).toLowerCase()) {
      throw new Error('The covenant id does not match the transaction. Nothing was signed.');
    }
    return { txJsonString, options, covenantId: plan.covenant_id, listingScript: String(sp.signature_script_hex) };
  }
  const { digests } = previewSignPskt({ txJsonString, options });
  if (!plan.sighash || digests[0]?.sighashHex !== String(plan.sighash).toLowerCase()) {
    throw new Error('The rebuilt transaction does not match the server engine. Nothing was signed.');
  }
  return { txJsonString, options, covenantId: plan.covenant_id };
}

function signatureAt(signed, index) {
  if (Array.isArray(signed?.signatures)) {
    const matches = signed.signatures.filter((x) => safeUint(x.index) === index);
    if (matches.length > 1) throw new Error('The wallet returned conflicting signatures.');
    const s = matches[0];
    return s ? String(s.signatureHex ?? s.signature_hex ?? '').toLowerCase() : '';
  }
  const wire = typeof signed === 'string' ? JSON.parse(signed) : signed?.signedJson ? JSON.parse(signed.signedJson) : signed;
  const tx = wire?.transaction || wire?.tx || wire;
  const sigs = Object.values(tx?.inputs?.[index]?.partialSigs || {});
  return sigs.length === 1 ? String(sigs[0]).toLowerCase() : '';
}

function verifyInputs(txJsonString, signed, indexes, key) {
  const tx = JSON.parse(txJsonString);
  const known = new Set(tx.inputs.map(i => String(i.transactionId).toLowerCase() + ':' + i.index));
  if (known.size !== tx.inputs.length) throw new Error('This transaction repeats a coin.');
  const signInputs = indexes.map(index => ({ index, sighashType: 1 }));
  const { digests } = previewSignPskt({ txJsonString, options: { signInputs } });
  for (const { index, sighashHex } of digests) {
    const sig = signatureAt(signed, index);
    const spk = tx.inputs[index].utxo.scriptPublicKey;
    if (!/^0000aa20[0-9a-f]{64}87$/.test(spk) && spk !== '0000' + p2pkScript(key)) throw new Error('The payment input does not match your wallet.');
    if (!/^[0-9a-f]{128}$/.test(sig) || !schnorr.verify(sig, sighashHex, key)) {
      throw new Error(`The wallet signature for input ${index} did not verify. Check the account and sign again.`);
    }
  }
  assertStorageMass(tx);
}

function checkFinalFee(tx, rest) {
  const mass = relayMass({
    payload_hex: rest.payload,
    inputs: rest.inputs.map(i => ({ compute_budget: i.computeBudget, signature_script_hex: i.signatureScript })),
    outputs: rest.outputs.map(o => ({ script_public_key_hex: o.scriptPublicKey.scriptPublicKey, covenant: o.covenant })),
  });
  const paid = tx.inputs.reduce((sum, i) => sum + amountOf(i.utxo.amount), 0n)
    - rest.outputs.reduce((sum, o) => sum + amountOf(o.amount), 0n);
  const minimum = BigInt(mass) * BigInt(FEE_SOMPI_PER_GRAM);
  if (paid < minimum) throw new Error(`The signed transaction needs at least ${minimum} sompi in fees. Rebuild before sending.`);
}

function restTx(txJsonString, scripts) {
  const req = JSON.parse(txJsonString);
  return {
    version: 1,
    inputs: req.inputs.map((inp, i) => ({
      previousOutpoint: { transactionId: inp.transactionId, index: Number(inp.index) },
      signatureScript: scripts[i],
      sequence: restInteger(inp.sequence),
      sigOpCount: Number(inp.sigOpCount ?? 0),
      ...(inp.computeBudget != null ? { computeBudget: Number(inp.computeBudget) } : {}),
    })),
    outputs: req.outputs.map((o) => {
      const spk = String(o.scriptPublicKey);
      return { amount: String(o.value), scriptPublicKey: { version: parseInt(spk.slice(0, 4), 16), scriptPublicKey: spk.slice(4) }, ...(o.covenant ? { covenant: { ...o.covenant } } : {}) };
    }),
    lockTime: 0,
    subnetworkId: NATIVE_SUBNETWORK,
    payload: req.payload || '',
  };
}

/** POST /covenant/broadcast body for a signed create. */
export function genesisBroadcastBody(txJsonString, signed, { checkOnly = true, address, listingScript } = {}) {
  const sig = signatureAt(signed, 0);
  if (!/^[0-9a-f]{128}$/.test(sig)) throw new Error('The wallet did not return a signature for your coin.');
  const tx = JSON.parse(txJsonString);
  const n = tx.inputs.length;
  const key = /^000020([0-9a-f]{64})ac$/.exec(tx.inputs[0].utxo.scriptPublicKey)?.[1];
  if (!key || n > 2) throw new Error('Unexpected game funding inputs.');
  verifyInputs(txJsonString, signed, [0], key);
  const scripts = [`41${sig}01`];
  if (n > 1) {
    if (!/^[0-9a-f]+$/.test(String(listingScript || ''))) throw new Error('The event listing input has no script.');
    scripts.push(String(listingScript));
  }
  const transaction = restTx(txJsonString, scripts);
  checkFinalFee(tx, transaction);
  return { network: 'mainnet', ...(checkOnly ? { check_only: true } : {}), transaction, ...(address ? { source_addresses: [address] } : {}) };
}

// The smallest change worth keeping after a split: below about 0.1 KAS an output carries so much
// storage mass (KIP-9) that the node refuses the transaction, and the change pays the join fee.
export const SPLIT_MIN_CHANGE_SOMPI = 20000000;

/**
 * Joining a tic tac toe match needs one coin worth exactly the match amount. The split sends
 * that amount from one of the player's coins back to the same wallet, with the rest as change,
 * so the join can follow with the exact coin and the change for its network fee.
 * Returns null when the wallet already holds the exact coin plus a fee coin.
 */
export function planJoinCoins(coins, oneSompi, networkFee = NETWORK_FEE_SOMPI) {
  const one = BigInt(oneSompi);
  const exact = pickCoin(coins, one, { exact: true });
  const fee = exact ? (pickCoin(coins, Math.max(Number(networkFee), FEE_COIN_MIN_SOMPI), { skip: [exact] }) || null) : null;
  if (exact && fee) return { ready: true, exact, fee };
  const need = one + BigInt(networkFee) + BigInt(SPLIT_MIN_CHANGE_SOMPI);
  const source = pickCoin(coins, need);
  if (!source) return { ready: false, split: null, need };
  return { ready: false, split: source, need };
}

/** The wallet request for the split: version 1, no payload, both outputs pay this wallet. */
export function splitRequest(coin, oneSompi, xonly, { game, networkFee = NETWORK_FEE_SOMPI } = {}) {
  const one = BigInt(oneSompi);
  const change = coin.amount - one - BigInt(networkFee);
  if (change < BigInt(SPLIT_MIN_CHANGE_SOMPI)) throw new Error('This coin is too small to split off the exact amount.');
  const own = `0000${p2pkScript(xonly)}`;
  const tx = {
    version: 1,
    inputs: [coinInput(coin, xonly)],
    outputs: [{ value: one.toString(), scriptPublicKey: own }, { value: change.toString(), scriptPublicKey: own }],
    subnetworkId: NATIVE_SUBNETWORK, lockTime: '0', gas: '0', payload: '',
  };
  pendingChain.assertAvailable(tx.inputs);
  assertStorageMass(tx);
  const options = { signInputs: [{ index: 0, sighashType: 1 }], covexReview: { entry: 'split_exact_amount', game: String(game || '') } };
  return { txJsonString: JSON.stringify(tx), options, exactIndex: 0, changeIndex: 1 };
}

/** POST /covenant/broadcast body for a signed split (one pay to key input). */
export function splitBroadcastBody(txJsonString, signed, { checkOnly = true, address } = {}) {
  return genesisBroadcastBody(txJsonString, signed, { checkOnly, address });
}

/**
 * The wallet request for a covenant spend plan (join, move, resign, timeout, claim, cancel,
 * refund). `coins` are the player's own coins added after the covenant input: for a join the
 * first one is the exact deposit, and the last pays the network fee with change back.
 */
export function spendRequest(plan, { coins = [], xonly, coinCovenantId, coinDaaScore, game, networkFee } = {}) {
  if (networkFee == null) networkFee = coins.length ? estimateSpendFee(plan, { extraInputs: coins.length }) : NETWORK_FEE_SOMPI;
  hexSize(plan.payload_hex);
  const coinValue = plan.inputs.reduce((sum, i) => sum + amountOf(i.value_sompi), 0n);
  const outTotal = plan.outputs.reduce((sum, o) => sum + amountOf(o.value_sompi), 0n);
  const extraInputs = coins.map((c) => coinInput(c, xonly, plan.funding_input_compute_budget));
  const extraOutputs = [];
  if (coins.length) {
    const added = coins.reduce((s, c) => s + amountOf(c.amount), 0n);
    const change = coinValue + added - outTotal - amountOf(networkFee);
    if (change < 0n) throw new Error('Your coins do not cover this step plus the network fee.');
    if (change > 0n) extraOutputs.push({ value: change.toString(), scriptPublicKey: `0000${p2pkScript(xonly)}` });
  }
  const request = walletRequestFromPlan(plan, { extraInputs, extraOutputs, signExtra: coins.map((_, i) => i), coinCovenantId, coinDaaScore, game });
  pendingChain.assertAvailable(JSON.parse(request.txJsonString).inputs);
  return request;
}

export function spendBroadcastBody(plan, signed, { txJsonString, xonly, checkOnly = true, address }) {
  const tx = JSON.parse(txJsonString);
  const indexes = tx.inputs.map((_, i) => i).filter(i => i >= plan.inputs.length || plan.inputs[i].sig_slots?.length);
  verifyInputs(txJsonString, signed, indexes, xonly);
  const verified = { signatures: indexes.map(index => ({ index, signatureHex: signatureAt(signed, index) })) };
  const body = broadcastBodyFromSigned(plan, verified, { walletXonlyHex: xonly, txJsonString, checkOnly });
  body.transaction.lockTime = restInteger(tx.lockTime);
  body.transaction.inputs.forEach((i, k) => { i.sequence = restInteger(tx.inputs[k].sequence); });
  checkFinalFee(tx, body.transaction);
  const n = body.transaction.inputs.length;
  if (address && n > plan.inputs.length) body.source_addresses = Array.from({ length: n }, (_, i) => (i < plan.inputs.length ? '' : address));
  return body;
}

export async function postJson(path, body, fetchImpl = globalThis.fetch, { accountAddress } = {}) {
  if (path === '/covenant/broadcast') {
    const out = await submitCovenantSpend(body, { fetchImpl, accountAddress });
    return { ok: true, status: 200, body: out };
  }
  return requestJson(path, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify(body) }, { fetchImpl });
}

/** The engine verdict of a check_only broadcast, in plain words. */
export function verdictOf(reply) {
  const b = reply?.body || {};
  // a check_only pass from POST /covenant/broadcast is
  // { checked: true, may_submit: true, accepted: false } because nothing was submitted;
  // reading only `accepted` refused every create, join and move on every event site.
  const accepted = reply?.ok === true && affirmativeCheck(b);
  return { accepted, reason: String(b.reason || b.error || (accepted ? 'The network engine accepted this transaction.' : 'The server engine did not accept this transaction.')) };
}

// ── Tic tac toe: the next state the script will demand, mirrored for the plan request ──

const LINES = [[0, 1, 2], [3, 4, 5], [6, 7, 8], [0, 3, 6], [1, 4, 7], [2, 5, 8], [0, 4, 8], [2, 4, 6]];

export function ticBoard(state) {
  return Array.from({ length: 9 }, (_, i) => Number(state?.[`c${i}`] ?? 0));
}

export function ticWinner(cells) {
  for (const [a, b, c] of LINES) if (cells[a] && cells[a] === cells[b] && cells[a] === cells[c]) return cells[a];
  return 0;
}

/** next_state for move(cell), exactly as tic_match.sil computes it; throws on an illegal move. */
export function ticMoveState(state, cell) {
  const s = state || {};
  if (Number(s.phase) !== 1) throw new Error('This match is not in play.');
  const i = Number(cell);
  const cells = ticBoard(s);
  if (!Number.isInteger(i) || i < 0 || i > 8 || cells[i] !== 0) throw new Error('That square is taken.');
  const turn = Number(s.turn);
  cells[i] = turn;
  const w = ticWinner(cells);
  const moves = Number(s.moves) + 1;
  let phase = 1, winner = 0, next = turn === 2 ? 1 : 2;
  if (w === turn) { phase = 2; winner = turn; next = turn; }
  if (w === 0 && moves === 9) { phase = 2; winner = 3; }
  return { phase, turn: next, moves, winner, [`c${i}`]: turn };
}

/** Whose key moves now, or null. */
export function ticToMove(state) {
  if (Number(state?.phase) !== 1) return null;
  return Number(state.turn) === 1 ? String(state.x_pk) : String(state.o_pk);
}

/** Outputs for claim (anyone may send it; the script fixes who gets what). */
/* * v7 tic: the fee is paid as its own coin to the event fee vault, P2SH. */
export function ticPaysVault(row) {
  return !!row && row.legacy !== true && row.state?.commit != null && /^[0-9a-f]{64}$/i.test(String(row.state?.owner_pk || ''));
}

export function ticClaimOutputs(state, networkFee = NETWORK_FEE_SOMPI, coinValueSompi = null, vaultHash = null) {
  if (vaultHash) {
    if (typeof vaultHash !== 'string' || !HEX32.test(vaultHash.toLowerCase())) throw new Error('Invalid game fee vault.');
    const c = ticClaimOutputs(state, networkFee, coinValueSompi, null);
    if (!c.nextState) return c;
    const v = { script_public_key_hex: `aa20${String(vaultHash).toLowerCase()}87`, value_sompi: c.successorValue };
    return { nextState: null, outputs: [v, ...c.outputs] };
  }
  const amount = exactNumber(state.amount), feeBps = exactNumber(state.fee_bps), winner = exactNumber(state.winner);
  if (amount < 100 || amount > 10000000 || feeBps > 5000 || ![1,2,3].includes(winner)) throw new Error('Check the game fee and recorded result before claiming.');
  exactNumber(2n * BigInt(amount) * BigInt(UNIT));
  const one = amount * UNIT;
  const feeUnits = Math.floor((amount * 2 * feeBps) / 10000);
  const payUnits = amount * 2 - feeUnits;
  const half = Math.floor(feeUnits / 2);
  const x = p2pkScript(state.x_pk), o = p2pkScript(state.o_pk);
  const nf = exactNumber(networkFee);
  const pool = amount * 2 * UNIT;
  const avail = coinValueSompi == null ? pool : exactNumber(coinValueSompi);
  if (!nf || nf > 5000000 || avail > pool || avail < pool - TIC_FORFEIT_FEE_SOMPI ||
      avail <= nf + feeUnits * UNIT) throw new Error('The game amount cannot cover this payout and fee.');
  if (winner === 3 && half > 0) {
    const keep = half * 2 * UNIT;
    const each = Math.min(one - half * UNIT, Math.floor((avail - keep) / 2)) - Math.ceil(nf / 2);
    return { nextState: { phase: 3 }, successorValue: keep, outputs: [{ script_public_key_hex: x, value_sompi: each }, { script_public_key_hex: o, value_sompi: each }] };
  }
  if (winner === 3) {
    const each = Math.min(one, Math.floor(avail / 2)) - Math.ceil(nf / 2);
    return { nextState: null, outputs: [{ script_public_key_hex: x, value_sompi: each }, { script_public_key_hex: o, value_sompi: each }] };
  }
  const to = winner === 1 ? x : o;
  const maxPay = Math.min(payUnits * UNIT, avail - feeUnits * UNIT) - nf;
  if (feeUnits === 0) return { nextState: null, outputs: [{ script_public_key_hex: to, value_sompi: maxPay }] };
  return { nextState: { phase: 3 }, successorValue: feeUnits * UNIT, outputs: [{ script_public_key_hex: to, value_sompi: maxPay }] };
}

/** The prepare-join / prepare-move request for one tic tac toe action. */
// ── Event deposits (price_event, guess_cent) ──

/** The receipt coin every deposit creates; the script returns it with the payout. */
export { RECEIPT_VALUE_SOMPI };

/** USD text such as 0.12 to whole cents, or null. */
export function usdToCents(text) {
  const t = String(text ?? '').trim();
  if (!/^\d{1,7}(\.\d{1,2})?$/.test(t)) return null;
  const [w, f = ''] = t.split('.');
  return Number(w) * 100 + Number((f + '00').slice(0, 2));
}

/** USD text such as 0.0315 to pips (0.0001 USD, 0..1,000,000,000), or null. */
export function usdToPips(text) {
  const t = String(text ?? '').trim();
  if (!/^\d{1,5}(\.\d{1,4})?$/.test(t)) return null;
  const [w, f = ''] = t.split('.');
  const v = Number(w) * 10000 + Number((f + '0000').slice(0, 4));
  return v >= 0 && v <= 1000000000 ? v : null;
}

/** KAS text to units of 0.01 KAS, or null. */
export function kasToUnits(text) {
  const t = String(text ?? '').trim();
  if (!/^\d{1,9}(\.\d{1,2})?$/.test(t)) return null;
  const [w, f = ''] = t.split('.');
  return Number(w) * 100 + Number((f + '00').slice(0, 2));
}

/** prepare-deposit body for an event row. */
export function eventDepositBody(row, { choice, units, xonly }) {
  const coin = row.current_coin || {};
  return {
    covenant_id: row.covenant_id, coin_tx_id: coin.tx_id, coin_index: outputIndex(coin.index), coin_value_sompi: exactNumber(coin.value_sompi),
    redeem_hex: row.redeem_hex, choice: Number(choice), amount: Number(units), owner_pk_hex: xonly,
  };
}

/** The coin paying a deposit: exactly the need, or enough to leave change of at least 0.2 KAS. */
export function depositCoin(coins, units, networkFee = 3500000) {
  const need = BigInt(units) * BigInt(UNIT) + BigInt(RECEIPT_VALUE_SOMPI) + BigInt(networkFee);
  return { need, coin: pickCoin(coins, need, { exact: true }) || pickCoin(coins, need + BigInt(SPLIT_MIN_CHANGE_SOMPI)) };
}

export function ticSpendRequest(row, entry, { xonly, cell, secret, joinerSalt } = {}) {
  const st = row.state || {};
  const coin = row.current_coin || {};
  const base = { covenant_id: row.covenant_id, coin_tx_id: coin.tx_id, coin_index: outputIndex(coin.index), coin_value_sompi: exactNumber(coin.value_sompi), redeem_hex: row.redeem_hex };
  const pool = exactNumber(amountOf(st.amount) * BigInt(UNIT) * 2n);
  const seat = st.commit != null;
  if (entry === 'join') {
    if (seat) {
      const salt = String(joinerSalt || randomHex32()).toLowerCase();
      return { path: 'prepare-join', body: { ...base, args: { joiner: xonly, joiner_salt: salt }, next_state: { phase: 4, o_pk: xonly, salt }, successor_value_sompi: pool } };
    }
    return { path: 'prepare-join', body: { ...base, args: { joiner: xonly }, next_state: { phase: 1, o_pk: xonly }, successor_value_sompi: pool } };
  }
  if (entry === 'reveal') {
    const s = String(secret || '').trim().toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(s)) throw new Error('Enter the 32 byte secret hex from when you opened the match.');
    if (st.commit && commitOfSecret(s) !== String(st.commit).toLowerCase()) throw new Error('That secret does not match this match commit.');
    const turn = joinerIsFirst(s, st.salt) ? 2 : 1;
    return { path: 'prepare-move', body: { ...base, entry: 'reveal', args: { secret: s }, next_state: { phase: 1, turn }, successor_value_sompi: pool } };
  }
  if (entry === 'forfeit') {
    return { path: 'prepare-move', body: { ...base, entry: 'forfeit', args: {}, next_state: { phase: 2, winner: 2 }, successor_value_sompi: pool - TIC_FORFEIT_FEE_SOMPI } };
  }
  if (entry === 'move') return { path: 'prepare-move', body: { ...base, entry, args: { cell: Number(cell) }, next_state: ticMoveState(st, cell), successor_value_sompi: pool } };
  if (entry === 'resign') return { path: 'prepare-move', body: { ...base, entry, args: {}, next_state: { phase: 2, winner: Number(st.turn) === 1 ? 2 : 1 }, successor_value_sompi: pool } };
  if (entry === 'timeout') return { path: 'prepare-move', body: { ...base, entry, lock_time: exactNumber(st.play_deadline), args: {}, next_state: { phase: 2, winner: Number(st.turn) === 1 ? 2 : 1 }, successor_value_sompi: pool } };
  if (entry === 'cancel' || entry === 'refund') {
    return { path: 'prepare-move', body: { ...base, entry, args: {}, ...(entry === 'refund' ? { lock_time: exactNumber(st.join_deadline) } : {}), outputs: [{ script_public_key_hex: p2pkScript(st.x_pk), value_sompi: Number(coin.value_sompi) - NETWORK_FEE_SOMPI }] } };
  }
  if (entry === 'claim') {
    const c = ticClaimOutputs(st, NETWORK_FEE_SOMPI, base.coin_value_sompi, ticPaysVault(row) ? st.owner_pk : null);
    return { path: 'prepare-move', body: { ...base, entry, args: {}, ...(c.nextState ? { next_state: c.nextState, successor_value_sompi: c.successorValue } : {}), outputs: c.outputs } };
  }
  throw new Error(`${entry} is not a tic tac toe action.`);
}

/** Which actions need the player's own coin besides the covenant coin. */
export function needsOwnCoin(entry) {
  return entry === 'join' || entry === 'move' || entry === 'resign' || entry === 'timeout' || entry === 'reveal';
}

/** POST /covenant/broadcast body for a plan with no signature slot (claim, refund, timeout). */
export function plainBroadcastBody(plan, { checkOnly = true } = {}) {
  hexSize(plan.payload_hex);
  const inputs = plan.inputs.map((inp, i) => {
    if (Array.isArray(inp.sig_slots) && inp.sig_slots.length) throw new Error(`Input ${i} needs a wallet signature.`);
    if (inp.compute_budget == null) throw new Error(`Plan input ${i} has no compute budget yet. The server adds it in its next update.`);
    return {
      previousOutpoint: { transactionId: String(inp.previous_outpoint.transaction_id), index: outputIndex(inp.previous_outpoint.index) },
      signatureScript: String(inp.signature_script_hex), sequence: restInteger(inp.sequence), sigOpCount: 0, computeBudget: checkedBudget(inp.compute_budget),
    };
  });
  const outputs = plan.outputs.map((o) => ({ amount: amountOf(o.value_sompi).toString(), scriptPublicKey: { version: 0, scriptPublicKey: String(o.script_public_key_hex) }, ...(o.covenant ? { covenant: { authorizingInput: o.covenant.authorizing_input, covenantId: o.covenant.covenant_id } } : {}) }));
  return { network: 'mainnet', ...(checkOnly ? { check_only: true } : {}), transaction: { version: 1, inputs, outputs, lockTime: restInteger(plan.lock_time), subnetworkId: NATIVE_SUBNETWORK, payload: /^([0-9a-f]{2})*$/i.test(String(plan?.payload_hex || '')) ? String(plan?.payload_hex || '').toLowerCase() : '' } };
}

/** True when the plan has a slot this wallet must sign. */
export function planNeedsSignature(plan) {
  return (plan?.inputs || []).some((i) => Array.isArray(i.sig_slots) && i.sig_slots.length);
}
