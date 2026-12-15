// gamePlay.js - every covenant game action through the player's own Covex Wallet (owner t40u).
//
// The chain decides everything (owner t27u). This module only:
//   1. asks a backend prepare route for the UNSIGNED version 1 transaction,
//   2. adds the player's own coin(s) for the deposit and the network fee, with change back,
//   3. hands the exact transaction to the wallet (signPskt), which shows it and signs,
//   4. asks POST /covenant/broadcast with check_only, so the server's engine replays the
//      signed transaction against node-sourced coins before anything is sent,
//   5. sends only when the player taps Send after an engine Accepted.
// It never holds a key, never signs and never decides an outcome; the script does.

import { walletRequestFromPlan, broadcastBodyFromSigned } from './redeemer/v1PlanSigning.js';
import { assertStorageMass } from './storageMass.js';
import { previewSignPskt } from '../wallet/ext/signPskt.js';
import { expectedP2shScriptHex, hexToBytes, bytesToHex } from './redeemer/covenantRedeemer.js';
import { blake2b } from '@noble/hashes/blake2b';
import { apiUrl } from './apiBase';
import { commitOfSecret, joinerIsFirst, randomHex32 } from './commitReveal.js';

// Owner t22s1: a covenant spend that carries the player's own fee or deposit coin (join, move,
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

// 0.02 KAS. The node refused 0.002 KAS for a create (it asked 0.0122 KAS, mainnet 2026-11-25), so
// this is the floor for covenant-paid steps, still inside every template's 0.05 KAS FEE_CAP.
export const NETWORK_FEE_SOMPI = 2500000;
export const TIC_FORFEIT_FEE_SOMPI = 2500000;
// Toccata relay fee: about 100 sompi per gram of mass, and mass is about the serialized size plus
// 1000 grams per compute budget unit (a create with budget 11 and about 1250 bytes needed 1224400).
export const FEE_SOMPI_PER_GRAM = 100;
export const MASS_PER_BUDGET_UNIT = 1000;
/** A wallet coin big enough to pay the fee of a large covenant step (chess moves need about 0.09 KAS). */
export const FEE_COIN_MIN_SOMPI = 20000000;

/**
 * The network fee a wallet-funded covenant spend needs: the relay fee rate times the estimated
 * mass of the plan plus `extraInputs` pay to key coins and `extraOutputs` change outputs, with a
 * 15 percent margin, never below NETWORK_FEE_SOMPI.
 */
export function estimateSpendFee(plan, { extraInputs = 0, extraOutputs = 1 } = {}) {
  const ins = Array.isArray(plan?.inputs) ? plan.inputs : [];
  const outs = Array.isArray(plan?.outputs) ? plan.outputs : [];
  let size = 94 + String(plan?.payload_hex || '').length / 2;
  let compute = 0;
  for (const i of ins) {
    size += 52 + String(i.signature_script_hex || '').length / 2;
    const sigOps = Array.isArray(i.sig_slots) ? i.sig_slots.length : 0;
    compute += MASS_PER_BUDGET_UNIT * (Number(i.compute_budget || 0) + sigOps);
  }
  for (const o of outs) {
    const l = String(o.script_public_key_hex || '').length / 2;
    size += 18 + l + (o.covenant ? 34 : 0);
    compute += (2 + l) * 10;
  }
  size += extraInputs * (52 + 66) + extraOutputs * (18 + 34);
  const fBudget = Number(plan?.funding_input_compute_budget || 11);
  compute += extraInputs * MASS_PER_BUDGET_UNIT * (fBudget + 1) + extraOutputs * (2 + 34) * 10 + size;
  const mass = Math.max(compute, 2 * size);
  const fee = Math.ceil(FEE_SOMPI_PER_GRAM * mass * 1.15);
  return Math.max(NETWORK_FEE_SOMPI, Math.ceil(fee / 100000) * 100000);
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
  for (const r of Array.isArray(rows) ? rows : []) {
    const e = r?.utxoEntry || r?.entry || {};
    const spk = String(e?.scriptPublicKey?.scriptPublicKey ?? e?.scriptPublicKey ?? '').toLowerCase();
    const txid = String(r?.outpoint?.transactionId ?? '').toLowerCase();
    if (spk !== script || !HEX32.test(txid) || e.isCoinbase) continue;
    out.push({ txid, index: Number(r.outpoint.index ?? 0), amount: BigInt(String(e.amount ?? '0')), daa: String(e.blockDaaScore ?? '0'), address: r.address || null });
  }
  return out.sort((a, b) => (a.amount < b.amount ? -1 : a.amount > b.amount ? 1 : 0));
}

export async function fetchWalletCoins(address, xonly, fetchImpl = globalThis.fetch) {
  const res = await fetchImpl(apiUrl(`/address/${encodeURIComponent(address)}/utxos`), { headers: { accept: 'application/json' }, cache: 'no-store' });
  if (!res?.ok) throw new Error('The index did not return your coins. Try again in a moment.');
  return walletCoins(await res.json(), xonly);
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
  const b = Number(budget);
  return {
    transactionId: c.txid,
    index: c.index,
    sequence: '0',
    sigOpCount: 0,
    computeBudget: Number.isInteger(b) && b > 0 && b <= 0xffff ? b : FUNDING_INPUT_COMPUTE_BUDGET,
    signatureScript: '',
    utxo: { address: c.address, amount: c.amount.toString(), scriptPublicKey: `0000${p2pkScript(xonly)}`, blockDaaScore: c.daa, isCoinbase: false, covenantId: null },
  };
}

/** The genesis payload the backend commits to: aa 20 blake2b256(redeem) redeem. */
export function genesisPayloadHex(redeemHex) {
  const redeem = hexToBytes(String(redeemHex).toLowerCase());
  return `aa20${bytesToHex(blake2b(redeem, { dkLen: 32 }))}${bytesToHex(redeem)}`;
}

/** prepare-create body funding block for one wallet coin. */
/**
 * v9 (owner pt126u): the network fee a create needs. A game of an event with an enforced creator fee
 * also spends the event listing coin, whose signature script carries the game code, so the create is
 * much larger than a plain genesis. Same relay rule as estimateSpendFee (100 sompi per gram of
 * max(compute mass, 2 x size), 15 percent margin), never below NETWORK_FEE_SOMPI.
 */
export function createFeeSompi(prep) {
  const sp = prep?.listing_spawn;
  let size = 94 + String(genesisPayloadHex(prep?.redeem_hex || '') || '').length / 2;
  let compute = 0;
  const input = (sigLen, budget) => { size += 62 + sigLen; compute += 100 * (Number(budget) || 0) + 1000; };
  const output = (spkLen, cov) => { size += 18 + spkLen + (cov ? 34 : 0); compute += 10 * (2 + spkLen); };
  input(66, prep?.plan?.funding_input_compute_budget ?? prep?.funding_input_compute_budget ?? 11);
  if (sp) input(String(sp.signature_script_hex || '').length / 2, sp.compute_budget || 1);
  output(35, true);
  if (sp) output(35, true);
  output(34, false);
  compute += size;
  const fee = Math.ceil(FEE_SOMPI_PER_GRAM * Math.max(compute, 2 * size) * 1.15);
  return Math.max(NETWORK_FEE_SOMPI, Math.ceil(fee / 100000) * 100000);
}

export function fundingFor(coin, stakeSompi, xonly, networkFee = NETWORK_FEE_SOMPI) {
  const change = coin.amount - BigInt(stakeSompi) - BigInt(networkFee);
  if (change < 0n) throw new Error('This coin does not cover the amount plus the network fee.');
  return {
    outpoint_hex: coin.txid, outpoint_index: coin.index,
    input_amount: Number(coin.amount), stake_sompi: Number(stakeSompi), change_sompi: Number(change),
    spender_script_hex: p2pkScript(xonly), block_daa_score: Number(coin.daa),
  };
}

/**
 * The wallet request for a create (version 1 genesis). The transaction is rebuilt here and its
 * sighash must equal the one the backend's engine computed; any difference is refused, so the
 * wallet never signs a transaction the server did not build the covenant id for.
 */
/** KIP-20 genesis covenant id: blake2b-256 keyed "CovenantID" over the authorizing outpoint and its authorized outputs. */
export function genesisCovenantId(txid, index, outs) {
  const u32 = (n) => { const b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, Number(n), true); return b; };
  const u64 = (n) => { const b = new Uint8Array(8); new DataView(b.buffer).setBigUint64(0, BigInt(n), true); return b; };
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
    inputs.push({ transactionId: sp.outpoint.transaction_id, index: Number(sp.outpoint.index), sequence: '0', sigOpCount: 0, computeBudget: Number(sp.compute_budget || 1), signatureScript: '',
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
    const s = signed.signatures.find((x) => Number(x.index) === index);
    return s ? String(s.signatureHex ?? s.signature_hex ?? '').toLowerCase() : '';
  }
  const wire = typeof signed === 'string' ? JSON.parse(signed) : signed?.signedJson ? JSON.parse(signed.signedJson) : signed;
  const tx = wire?.transaction || wire?.tx || wire;
  const sigs = Object.values(tx?.inputs?.[index]?.partialSigs || {});
  return sigs.length === 1 ? String(sigs[0]).toLowerCase() : '';
}

function restTx(txJsonString, scripts) {
  const req = JSON.parse(txJsonString);
  return {
    version: 1,
    inputs: req.inputs.map((inp, i) => ({
      previousOutpoint: { transactionId: inp.transactionId, index: Number(inp.index) },
      signatureScript: scripts[i],
      sequence: Number(inp.sequence ?? 0),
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
  const n = JSON.parse(txJsonString).inputs.length;
  const scripts = [`41${sig}01`];
  if (n > 1) {
    if (!/^[0-9a-f]+$/.test(String(listingScript || ''))) throw new Error('The event listing input has no script.');
    scripts.push(String(listingScript));
  }
  return { network: 'mainnet', ...(checkOnly ? { check_only: true } : {}), transaction: restTx(txJsonString, scripts), ...(address ? { source_addresses: [address] } : {}) };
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
  const coinValue = BigInt(plan.inputs.reduce((s, i) => s + Number(i.value_sompi || 0), 0));
  const outTotal = BigInt(plan.outputs.reduce((s, o) => s + Number(o.value_sompi || 0), 0));
  const extraInputs = coins.map((c) => coinInput(c, xonly, plan.funding_input_compute_budget));
  const extraOutputs = [];
  if (coins.length) {
    const added = coins.reduce((s, c) => s + c.amount, 0n);
    const change = coinValue + added - outTotal - BigInt(networkFee);
    if (change < 0n) throw new Error('Your coins do not cover this step plus the network fee.');
    if (change > 0n) extraOutputs.push({ value: change.toString(), scriptPublicKey: `0000${p2pkScript(xonly)}` });
  }
  return walletRequestFromPlan(plan, { extraInputs, extraOutputs, signExtra: coins.map((_, i) => i), coinCovenantId, coinDaaScore, game });
}

export function spendBroadcastBody(plan, signed, { txJsonString, xonly, checkOnly = true, address }) {
  const body = broadcastBodyFromSigned(plan, signed, { walletXonlyHex: xonly, txJsonString, checkOnly });
  const n = body.transaction.inputs.length;
  if (address && n > plan.inputs.length) body.source_addresses = Array.from({ length: n }, (_, i) => (i < plan.inputs.length ? '' : address));
  return body;
}

export async function postJson(path, body, fetchImpl = globalThis.fetch) {
  const res = await fetchImpl(apiUrl(path), { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify(body) });
  const out = await res.json().catch(() => null);
  return { ok: !!res.ok, status: res.status, body: out };
}

/** The engine verdict of a check_only broadcast, in plain words. */
export function verdictOf(reply) {
  const b = reply?.body || {};
  // grokbot3 CC-13 (owner t86u): a check_only pass from POST /covenant/broadcast is
  // { checked: true, may_submit: true, accepted: false } because nothing was submitted;
  // reading only `accepted` refused every create, join and move on every event site.
  const checkPassed = (reply?.ok !== false) && b.checked === true && b.may_submit === true && !b.error;
  const accepted = checkPassed || b.accepted === true || b.engine_accepted === true || b.engine === 'Accepted' || /^accepted/i.test(String(b.engine_verdict || ''));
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
/** v7 tic (owner t77u): the fee is paid as its own coin to the event fee vault, P2SH(owner_pk). */
export function ticPaysVault(row) {
  return !!row && row.legacy !== true && row.state?.commit != null && /^[0-9a-f]{64}$/i.test(String(row.state?.owner_pk || ''));
}

export function ticClaimOutputs(state, networkFee = NETWORK_FEE_SOMPI, coinValueSompi = null, vaultHash = null) {
  if (vaultHash) {
    const c = ticClaimOutputs(state, networkFee, coinValueSompi, null);
    if (!c.nextState) return c;
    const v = { script_public_key_hex: `aa20${String(vaultHash).toLowerCase()}87`, value_sompi: c.successorValue };
    return { nextState: null, outputs: [v, ...c.outputs] };
  }
  const amount = Number(state.amount), feeBps = Number(state.fee_bps), winner = Number(state.winner);
  const one = amount * UNIT;
  const feeUnits = Math.floor((amount * 2 * feeBps) / 10000);
  const payUnits = amount * 2 - feeUnits;
  const half = Math.floor(feeUnits / 2);
  const x = p2pkScript(state.x_pk), o = p2pkScript(state.o_pk);
  const nf = Number(networkFee);
  const pool = amount * 2 * UNIT;
  const avail = Number.isFinite(Number(coinValueSompi)) && Number(coinValueSompi) > 0 ? Number(coinValueSompi) : pool;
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
export const RECEIPT_VALUE_SOMPI = 50000000;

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
    covenant_id: row.covenant_id, coin_tx_id: coin.tx_id, coin_index: Number(coin.index || 0), coin_value_sompi: Number(coin.value_sompi),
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
  const base = { covenant_id: row.covenant_id, coin_tx_id: coin.tx_id, coin_index: Number(coin.index || 0), coin_value_sompi: Number(coin.value_sompi), redeem_hex: row.redeem_hex };
  const pool = Number(st.amount) * UNIT * 2;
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
  if (entry === 'timeout') return { path: 'prepare-move', body: { ...base, entry, args: {}, next_state: { phase: 2, winner: Number(st.turn) === 1 ? 2 : 1 }, successor_value_sompi: pool } };
  if (entry === 'cancel' || entry === 'refund') {
    return { path: 'prepare-move', body: { ...base, entry, args: {}, ...(entry === 'refund' && st.join_deadline != null ? { lock_time: Number(st.join_deadline) } : {}), outputs: [{ script_public_key_hex: p2pkScript(st.x_pk), value_sompi: Number(coin.value_sompi) - NETWORK_FEE_SOMPI }] } };
  }
  if (entry === 'claim') {
    const c = ticClaimOutputs(st, NETWORK_FEE_SOMPI, Number(coin.value_sompi || pool), ticPaysVault(row) ? st.owner_pk : null);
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
  const inputs = plan.inputs.map((inp, i) => {
    if (Array.isArray(inp.sig_slots) && inp.sig_slots.length) throw new Error(`Input ${i} needs a wallet signature.`);
    if (inp.compute_budget == null) throw new Error(`Plan input ${i} has no compute budget yet. The server adds it in its next update.`);
    return {
      previousOutpoint: { transactionId: String(inp.previous_outpoint.transaction_id), index: Number(inp.previous_outpoint.index || 0) },
      signatureScript: String(inp.signature_script_hex), sequence: Number(inp.sequence ?? 0), sigOpCount: 0, computeBudget: Number(inp.compute_budget),
    };
  });
  const outputs = plan.outputs.map((o) => ({ amount: String(o.value_sompi), scriptPublicKey: { version: 0, scriptPublicKey: String(o.script_public_key_hex) }, ...(o.covenant ? { covenant: { authorizingInput: o.covenant.authorizing_input, covenantId: o.covenant.covenant_id } } : {}) }));
  return { network: 'mainnet', ...(checkOnly ? { check_only: true } : {}), transaction: { version: 1, inputs, outputs, lockTime: Number(plan.lock_time ?? 0), subnetworkId: NATIVE_SUBNETWORK, payload: /^([0-9a-f]{2})*$/i.test(String(plan?.payload_hex || '')) ? String(plan?.payload_hex || '').toLowerCase() : '' } };
}

/** True when the plan has a slot this wallet must sign. */
export function planNeedsSignature(plan) {
  return (plan?.inputs || []).some((i) => Array.isArray(i.sig_slots) && i.sig_slots.length);
}
