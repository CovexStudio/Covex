import { schnorrXonlyHexFromAddress } from './multiparty/kaspaAddress.js';
import { submitCovenantSpend } from './submitCovenantSpend.js';
// covexGames.js - Connect 4, checkers and the dead man's switch on Kaspa (,
// t27u, t40u, 2026-11-25).
//
// The covenant scripts decide everything: move validity, wins, draws, timeouts, check-ins,
// deadlines and payouts. This module only mirrors those rules so the board can offer legal
// moves, asks the server for an UNSIGNED version 1 plan (POST /games/{kind}/prepare-action),
// hands the signature slots to the connected wallet through v1PlanSigning.js, and relays the
// finished transaction to POST /covenant/broadcast (engine accept gate). Spends whose outcome
// the script already fixes (claim, timeout, trigger, challenge) have no signature at all, so
// anyone may relay them and no key is involved. Nothing here holds a key.

import { walletSignEntries } from './p2shSignInputs.js';
import { spanText } from './daa.js';


export const COVEX_KINDS = Object.freeze(['connect4', 'checkers', 'dead_switch']);
export const isCovexKind = (k) => COVEX_KINDS.includes(k);

const NATIVE_SUBNETWORK = '00'.repeat(20);
const HEX32 = /^[0-9a-f]{64}$/;
const ZERO32 = '00'.repeat(32);

// ── Board decoding ─────────────────────────────────────────────────────────────

export function boardBytes(hex, n) {
  const h = String(hex || '');
  const out = new Array(n).fill(0);
  for (let i = 0; i < n && i * 2 + 1 < h.length; i += 1) out[i] = parseInt(h.slice(i * 2, i * 2 + 2), 16) || 0;
  return out;
}

// ── Connect 4 (cell = row * 7 + col, row 0 at the bottom) ──────────────────────

export const C4_COLS = 7;
export const C4_ROWS = 6;

/** The row a disc dropped in `col` lands on, or -1 when the column is full. */
export function c4DropRow(board, col) {
  if (!Number.isInteger(col) || col < 0 || col >= C4_COLS) return -1;
  for (let r = 0; r < C4_ROWS; r += 1) if (!board[r * C4_COLS + col]) return r;
  return -1;
}

const C4_DIRS = [[0, 1], [1, 0], [1, 1], [1, -1]];

/** The four cells of a line of `who` through (row, col), or null. */
export function c4LineAt(board, row, col, who) {
  for (const [dr, dc] of C4_DIRS) {
    const cells = [[row, col]];
    for (const s of [1, -1]) {
      let r = row + dr * s;
      let c = col + dc * s;
      while (r >= 0 && r < C4_ROWS && c >= 0 && c < C4_COLS && board[r * C4_COLS + c] === who) {
        cells.push([r, c]);
        r += dr * s;
        c += dc * s;
      }
    }
    if (cells.length >= 4) return cells.map(([r, c]) => r * C4_COLS + c);
  }
  return null;
}

/** Any winning line already on the board (for display after the game ends). */
export function c4FindLine(board) {
  for (let i = 0; i < C4_ROWS * C4_COLS; i += 1) {
    const who = board[i];
    if (!who) continue;
    const line = c4LineAt(board, Math.floor(i / C4_COLS), i % C4_COLS, who);
    if (line) return line;
  }
  return null;
}

// ── Checkers (square = row * 8 + col, dark squares have (row + col) odd) ───────
// 1 = P1 man, 2 = P1 king, 3 = P2 man, 4 = P2 king. P1 starts on rows 0 to 2 and moves up.

export const owner = (p) => (p === 1 || p === 2 ? 1 : p === 3 || p === 4 ? 2 : 0);
const isKing = (p) => p === 2 || p === 4;
const dirsOf = (p) => {
  if (isKing(p)) return [[1, 1], [1, -1], [-1, 1], [-1, -1]];
  return owner(p) === 1 ? [[1, 1], [1, -1]] : [[-1, 1], [-1, -1]];
};
const inBoard = (r, c) => r >= 0 && r < 8 && c >= 0 && c < 8;

/** Capture targets of the piece on `sq`: [{ from, over, to }]. */
export function checkersJumpsFrom(board, sq) {
  const p = board[sq];
  if (!p) return [];
  const r = Math.floor(sq / 8);
  const c = sq % 8;
  const out = [];
  for (const [dr, dc] of dirsOf(p)) {
    const r1 = r + dr; const c1 = c + dc; const r2 = r + 2 * dr; const c2 = c + 2 * dc;
    if (!inBoard(r2, c2)) continue;
    const mid = board[r1 * 8 + c1];
    if (mid && owner(mid) !== owner(p) && !board[r2 * 8 + c2]) out.push({ from: sq, over: r1 * 8 + c1, to: r2 * 8 + c2 });
  }
  return out;
}

export function checkersStepsFrom(board, sq) {
  const p = board[sq];
  if (!p) return [];
  const r = Math.floor(sq / 8);
  const c = sq % 8;
  const out = [];
  for (const [dr, dc] of dirsOf(p)) {
    const r1 = r + dr; const c1 = c + dc;
    if (inBoard(r1, c1) && !board[r1 * 8 + c1]) out.push({ from: sq, to: r1 * 8 + c1 });
  }
  return out;
}

/**
 * Legal moves for `side` (1 or 2). A capture must be taken when one exists (anyone can prove a
 * missed capture on chain with the challenge entry), and a jump chain continues from chainSq.
 */
export function checkersMoves(board, side, chainSq = 64) {
  if (chainSq !== 64 && chainSq >= 0 && chainSq < 64) {
    return checkersJumpsFrom(board, chainSq).map((m) => ({ ...m, kind: 'jump' }));
  }
  const jumps = [];
  const steps = [];
  for (let sq = 0; sq < 64; sq += 1) {
    if (owner(board[sq]) !== side) continue;
    for (const m of checkersJumpsFrom(board, sq)) jumps.push({ ...m, kind: 'jump' });
    for (const m of checkersStepsFrom(board, sq)) steps.push({ ...m, kind: 'step' });
  }
  return jumps.length ? jumps : steps;
}

export function checkersCount(board, side) {
  return board.reduce((n, p) => n + (owner(p) === side ? 1 : 0), 0);
}

const DIRS = [[1, 1], [1, -1], [-1, 1], [-1, -1]];

/** A forced capture the last move skipped, as challenge args { sq, dir }, or null. */
export function checkersChallenge(st) {
  if (!st || Number(st.phase) !== 1) return null;
  const kind = Number(st.last_kind);
  const mover = 3 - Number(st.turn);
  const test = (board, sq) => {
    for (const j of checkersJumpsFrom(board, sq)) {
      const dr = Math.sign(Math.floor(j.to / 8) - Math.floor(sq / 8));
      const dc = Math.sign((j.to % 8) - (sq % 8));
      const dir = DIRS.findIndex(([a, b]) => a === dr && b === dc);
      if (dir >= 0) return { sq, dir };
    }
    return null;
  };
  if (kind === 1) {
    const prev = boardBytes(st.prev, 64);
    for (let sq = 0; sq < 64; sq += 1) if (owner(prev[sq]) === mover) { const c = test(prev, sq); if (c) return c; }
  }
  if (kind === 2 && Number(st.last_to) < 64) return test(boardBytes(st.board, 64), Number(st.last_to));
  return null;
}

// ── Plain text ─────────────────────────────────────────────────────────────────

export function daaText(daa) {
  // The same span words as every other interval on the site (lib/daa.js spanText).
  const n = Number(daa);
  if (!Number.isFinite(n) || n <= 0) return '';
  return spanText(n);
}

/** What the coin shows, as one sentence, from its state only. */
export function statusText(kind, st, me) {
  if (!st) return '';
  if (kind === 'dead_switch') {
    return `Check-ins ${st.checkins ?? 0}. If the holder does not check in for ${Number(st.interval).toLocaleString('en-US')} DAA (${daaText(st.interval)}), anyone can pay the heir.`;
  }
  const phase = Number(st.phase);
  const you = (n) => (me && st[n === 1 ? 'p1_pk' : 'p2_pk'] === me ? ' (you)' : '');
  if (phase === 0) return `Waiting for a second player${you(1) ? '. You opened it.' : '.'}`;
  if (phase === 3) return `Seated. Waiting for Player 1${you(1) ? ' (you)' : ''} to reveal who moves first.`;
  if (phase === 1) return `Player ${st.turn}${you(Number(st.turn))} to move.`;
  const w = Number(st.winner);
  if (w === 3) return 'Draw. Each player can be paid half; the event fee goes to the event fee vault.';
  if (w === 1 || w === 2) return `Player ${w}${you(w)} won. Anyone can send the payout.`;
  return 'Finished.';
}

export function mySide(st, me) {
  if (!st || !me) return 0;
  if (st.p1_pk === me) return 1;
  if (st.p2_pk === me && st.p2_pk !== ZERO32) return 2;
  return 0;
}

// ── Transactions ───────────────────────────────────────────────────────────────

/** The prepare-action body for a listed row. Values come only from the server row. */
export function actionBody(row, action, params = {}) {
  const coin = row?.current_coin || {};
  return {
    action,
    covenant_id: row?.covenant_id,
    coin_tx_id: coin.tx_id,
    coin_index: Number(coin.index ?? 0),
    coin_value_sompi: Number(coin.value_sompi),
    redeem_hex: row?.redeem_hex,
    params,
  };
}

/**
 * POST /covenant/broadcast body for a plan with no signature slot (claim, timeout, trigger,
 * challenge). The witness is already complete; the input sequence carries the relative lock.
 */
export function keylessBroadcastBody(plan, { checkOnly = false } = {}) {
  if (!plan || Number(plan.tx_version) !== 1) throw new Error('This needs a version 1 plan.');
  if (plan.inputs.some((i) => Array.isArray(i.sig_slots) && i.sig_slots.length)) {
    throw new Error('This spend needs a signature; use the wallet.');
  }
  const inputs = plan.inputs.map((inp, i) => {
    const op = inp.previous_outpoint || {};
    if (!HEX32.test(String(op.transaction_id || ''))) throw new Error(`Input ${i} outpoint is not a 32 byte txid.`);
    return {
      previousOutpoint: { transactionId: op.transaction_id, index: Number(op.index ?? 0) },
      signatureScript: String(inp.signature_script_hex || ''),
      sequence: Number(inp.sequence ?? 0),
      sigOpCount: 0,
      computeBudget: Number(inp.compute_budget ?? 0),
    };
  });
  const outputs = plan.outputs.map((o) => ({
    amount: String(o.value_sompi),
    scriptPublicKey: { version: 0, scriptPublicKey: String(o.script_public_key_hex) },
    ...(o.covenant ? { covenant: { authorizingInput: Number(o.covenant.authorizing_input ?? o.covenant.authorizingInput), covenantId: o.covenant.covenant_id ?? o.covenant.covenantId } } : {}),
  }));
  return {
    network: 'mainnet',
    ...(checkOnly ? { check_only: true } : {}),
    transaction: { version: 1, inputs, outputs, lockTime: Number(plan.lock_time ?? 0), subnetworkId: NATIVE_SUBNETWORK, payload: /^([0-9a-f]{2})*$/i.test(String(plan?.payload_hex || '')) ? String(plan?.payload_hex || '').toLowerCase() : '' },
  };
}

const JOIN_FEE_MIN = 2500000; // 0.025 KAS floor for join mass + compute budget
const MIN_CHANGE = 20000000; // 0.2 KAS, below this a change output is not standard (KIP-9)

export function estimateCovexJoinFee(plan, extraInputsCount = 1, extraOutputsCount = 1, computeBudget = 11) {
  const ins = Array.isArray(plan?.inputs) ? plan.inputs : [];
  const outs = Array.isArray(plan?.outputs) ? plan.outputs : [];
  let size = 94 + String(plan?.payload_hex || '').length / 2;
  let compute = 0;
  for (const i of ins) {
    size += 52 + String(i.signature_script_hex || '').length / 2;
    const sigOps = Array.isArray(i.sig_slots) ? i.sig_slots.length : 0;
    compute += 1000 * (Number(i.compute_budget || 0) + sigOps);
  }
  for (const o of outs) {
    const l = String(o.script_public_key_hex || '').length / 2;
    size += 18 + l + (o.covenant ? 34 : 0);
    compute += (2 + l) * 10;
  }
  size += extraInputsCount * (52 + 66) + extraOutputsCount * (18 + 34);
  const fBudget = Number.isInteger(Number(computeBudget)) && Number(computeBudget) > 0 ? Number(computeBudget) : 11;
  compute += extraInputsCount * 1000 * (fBudget + 1) + extraOutputsCount * (2 + 34) * 10 + size;
  const mass = Math.max(compute, 2 * size);
  const fee = Math.ceil(100 * mass * 1.15);
  return Math.max(JOIN_FEE_MIN, Math.ceil(fee / 100000) * 100000);
}

/**
 * Pick the joiner's own coins (pay to its key) for a join, largest first, and build the
 * funding inputs and change output in the wallet request shape.
 * utxos: [{ outpoint: { transactionId, index }, utxoEntry: { amount, scriptPublicKey: { scriptPublicKey }, blockDaaScore } }]
 */
export function joinFunding(utxos, { joinerXonly, address, addSompi, computeBudget = 11, plan = null }) {
  const spk = `20${joinerXonly}ac`;
  const own = (Array.isArray(utxos) ? utxos : [])
    .filter((u) => String(u?.utxoEntry?.scriptPublicKey?.scriptPublicKey || '').toLowerCase() === spk && !u?.utxoEntry?.isCoinbase)
    .map((u) => ({ u, v: BigInt(u.utxoEntry.amount) }))
    .sort((a, b) => (a.v > b.v ? -1 : a.v < b.v ? 1 : 0));
  const joinFee = plan ? estimateCovexJoinFee(plan, 1, 1, computeBudget) : JOIN_FEE_MIN;
  const need = BigInt(addSompi) + BigInt(joinFee);
  const picked = [];
  let sum = 0n;
  for (const c of own) {
    if (picked.length >= 6) break;
    picked.push(c);
    sum += c.v;
    if (sum === need || sum >= need + BigInt(MIN_CHANGE)) break;
  }
  if (sum < need) throw new Error('Your wallet does not hold enough KAS for this join and its network fee.');
  const change = sum - need;
  const extraInputs = picked.map(({ u }) => ({
    transactionId: String(u.outpoint.transactionId).toLowerCase(),
    index: Number(u.outpoint.index),
    sequence: '0',
    sigOpCount: 0,
    computeBudget: Number.isInteger(Number(computeBudget)) && Number(computeBudget) > 0 ? Number(computeBudget) : 11,
    signatureScript: '',
    utxo: {
      address,
      amount: String(u.utxoEntry.amount),
      scriptPublicKey: `0000${spk}`,
      blockDaaScore: String(u.utxoEntry.blockDaaScore ?? 0),
      isCoinbase: false,
    },
  }));
  const extraOutputs = change >= BigInt(MIN_CHANGE) ? [{ value: change.toString(), scriptPublicKey: `0000${spk}` }] : [];
  return { extraInputs, extraOutputs, signExtra: extraInputs.map((_, i) => i), feeSompi: Number(change >= BigInt(MIN_CHANGE) ? joinFee : need - BigInt(addSompi) + change) };
}

async function postJson(fetcher, url, body) {
  const res = await fetcher(url, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify(body) });
  const out = await res.json().catch(() => null);
  if (!res.ok || !out || out.success === false) throw new Error(out?.error || out?.reason || `The server refused (${res.status}).`);
  return out;
}

/**
 * Build, sign (when a slot needs it), relay and record one action on a listed row.
 * deps: { apiUrl, fetcher, signTransactionInputs, walletXonly, address, loadUtxos }
 * Returns { txId, plan }.
 */
export async function runCovexAction(kind, row, action, params, deps) {
  const { apiUrl, fetcher = fetch, signTransactionInputs, walletXonly, address, loadUtxos } = deps;
  const plan = await postJson(fetcher, apiUrl(`/games/${kind}/prepare-action`), actionBody(row, action, params));
  let body;
  if (plan.keyless) {
    body = keylessBroadcastBody(plan);
  } else {
    if (typeof signTransactionInputs !== 'function') throw new Error('Connect Covex Wallet to sign this move.');
    if (!HEX32.test(String(walletXonly || ''))) throw new Error('Connect Covex Wallet to sign this move.');
    if (schnorrXonlyHexFromAddress(address) !== walletXonly) throw new Error('Review the active mainnet account before signing this move.');
    let funding = {};
    if (plan.funding_input_needed) {
      if (typeof loadUtxos !== 'function') throw new Error('Your wallet coins could not be read.');
      const utxos = await loadUtxos(address);
      funding = joinFunding(utxos, { joinerXonly: walletXonly, address, addSompi: plan.funding.joiner_adds_sompi, computeBudget: plan.funding_input_compute_budget ?? plan.funding?.compute_budget ?? 11, plan });
    }
    const { walletRequestFromPlan, broadcastBodyFromSigned } = await import('./redeemer/v1PlanSigning.js');
    // The wallet shows the covenant fee of THIS step. A step that carries the coin forward
    // (a check in, a move) pays the covenant no fee; only the step that pays out does.
    const stepFee = entryFeeBps(action, plan);
    const req = walletRequestFromPlan(plan, { coinCovenantId: row.covenant_id, game: kind, ...funding, ...(stepFee === null ? {} : { feeBps: stepFee }) });
    const signed = await signTransactionInputs(req.txJsonString, walletSignEntries(req.options.signInputs), req.options);
    body = broadcastBodyFromSigned(plan, signed, { walletXonlyHex: walletXonly, txJsonString: req.txJsonString });
    if (address && body.transaction.inputs.length > plan.inputs.length) {
      body.source_addresses = body.transaction.inputs.map((_, i) => (i < plan.inputs.length ? '' : address));
    }
  }
  const { txid: txId } = await submitCovenantSpend(body, {
    accountAddress: plan.keyless ? undefined : address,
    fetchImpl: (_, init) => fetcher(apiUrl('/covenant/broadcast'), init),
  });
  const next = plan.successor;
  if (txId && next && next.redeem_hex) {
    // Recording the new coin right after the send used to get 409 "That coin is not unspent
    // at the address of this redeem": the node had not indexed it yet. Retry a few times
    // in the background; the listing also finds it on its own refresh.
    void observeWithRetry(fetcher, apiUrl(`/events/templates/${kind}/instances/${row.covenant_id}/observe`), {
      tx_id: txId, index: 0, redeem_hex: next.redeem_hex, value_sompi: Number(plan.outputs[0].value_sompi),
    }, deps.observeDelaysMs);
  }
  return { txId, plan };
}

/** The covenant fee in basis points the wallet should show for this step, or null to leave it to the plan. */
export function entryFeeBps(action, plan) {
  if (!plan) return null;
  if (plan.successor && action !== 'join') return 0;
  return null;
}

const OBSERVE_DELAYS_MS = [1500, 3000, 6000, 12000, 20000];

/** POST the observe body until the node shows the coin (409 means not indexed yet). Never throws. */
export async function observeWithRetry(fetcher, url, body, delays = OBSERVE_DELAYS_MS, wait = (ms) => new Promise((r) => setTimeout(r, ms))) {
  for (let i = 0; i <= delays.length; i += 1) {
    try {
      const res = await fetcher(url, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify(body) });
      if (res.ok) return true;
      if (res.status !== 409 && res.status !== 503) return false;
    } catch { /* network blip: try again */ }
    if (i < delays.length) await wait(delays[i]);
  }
  return false;
}

/** Joiner coins from the public Kaspa API (the CSP allows api.kaspa.org). */
export async function loadUtxosFromKaspaApi(address, fetcher = fetch) {
  const res = await fetcher(`https://api.kaspa.org/addresses/${encodeURIComponent(address)}/utxos`, { headers: { accept: 'application/json' } });
  if (!res.ok) throw new Error('Your wallet coins could not be read from the Kaspa API.');
  return res.json();
}

// ── Create ─────────────────────────────────────────────────────────────────────

/** The Covex fee vault of all three kinds (P2SH hash of contracts-next/feevault with the Covex key). */
export const COVEX_FEE_VAULT_HASH = 'a84674fbbdcc2f54b7168a410f69d25ba5a3e2063311b033eb1914dd17ae3a72';
export const MIN_STAKE_SOMPI = 1000000000; // 10 KAS per player
export const MAX_STAKE_SOMPI = 100000000000000; // 1,000,000 KAS per player
export const MIN_SWITCH_SOMPI = 2000000000; // 20 KAS
export const MAX_SWITCH_SOMPI = 100000000000000; // 1,000,000 KAS
export const GAS_SOMPI = 10000000; // 0.1 KAS each player adds for move fees

export function checkersStartHex() {
  let h = '';
  for (let r = 0; r < 8; r += 1) for (let c = 0; c < 8; c += 1) {
    const dark = (r + c) % 2 === 1;
    h += dark && r < 3 ? '01' : dark && r > 4 ? '03' : '00';
  }
  return h;
}

/**
 * Starting state for one of the three kinds, the same one POST /games/{kind}/prepare-create
 * builds. The server refuses to list a waiting coin whose state differs from this.
 * Returns { state, gamesBody, valueSompi } or { error }.
 */
export function covexStartState(kind, { creator, feeBps = 200, stakeSompi, moveWindowDaa = 36000, intervalDaa = 25920000, heir = '', depositSompi, commitHex = '' } = {}) {
  const key = String(creator || '').toLowerCase();
  if (!HEX32.test(key)) return { error: 'Connect Covex Wallet address first.' };
  if (!Number.isInteger(feeBps) || feeBps < 100 || feeBps > 200) return { error: 'The fee is the event fee (1% to 2%).' };
  if (kind === 'dead_switch') {
    const h = String(heir || '').trim().toLowerCase();
    if (!HEX32.test(h) || h === ZERO32) return { error: 'The heir is a 32 byte x only key in hex.' };
    if (h === key) return { error: 'The heir must be another key.' };
    if (!Number.isInteger(intervalDaa) || intervalDaa < 600 || intervalDaa > 3153600000) return { error: 'The interval is 600 to 3153600000 DAA.' };
    if (!Number.isInteger(depositSompi) || depositSompi < MIN_SWITCH_SOMPI + GAS_SOMPI) return { error: 'A switch starts with at least 20.1 KAS: 20 KAS stays in it and 0.1 KAS pays the check ins.' };
    if (depositSompi > MAX_SWITCH_SOMPI) return { error: 'The switch deposit is at most 1,000,000 KAS.' };
    const state = { fee_bps: feeBps, interval: intervalDaa, checkins: 0, holder_pk: key, heir_pk: h, fee_vault: COVEX_FEE_VAULT_HASH };
    return { state, valueSompi: depositSompi, gamesBody: { creator_pk: key, fee_bps: feeBps, interval_daa: intervalDaa, heir_pk: h, deposit_sompi: depositSompi } };
  }
  if (kind !== 'connect4' && kind !== 'checkers') return { error: 'Unknown game.' };
  if (!Number.isInteger(stakeSompi) || stakeSompi < MIN_STAKE_SOMPI) return { error: 'The deposit per player is at least 10 KAS.' };
  if (stakeSompi > MAX_STAKE_SOMPI) return { error: 'The deposit per player is at most 1,000,000 KAS.' };
  if (!Number.isInteger(moveWindowDaa) || moveWindowDaa < 600 || moveWindowDaa > 8640000) return { error: 'The move window is 600 to 8640000 DAA.' };
  const commit = String(commitHex || '').trim().toLowerCase();
  const seatFields = HEX32.test(commit) && commit !== ZERO32 ? { commit, salt: ZERO32 } : {};
  const common = { phase: 0, stake: stakeSompi, fee_bps: feeBps, move_window: moveWindowDaa, turn: 1 };
  const state = kind === 'connect4'
    ? { ...common, moves: 0, winner: 0, board: '00'.repeat(42), p1_pk: key, p2_pk: ZERO32, fee_vault: COVEX_FEE_VAULT_HASH, ...seatFields }
    : { ...common, plies: 0, winner: 0, chain_sq: 64, last_kind: 0, last_to: 64, draw_offer: 0, left1: 12, left2: 12, board: checkersStartHex(), prev: checkersStartHex(), p1_pk: key, p2_pk: ZERO32, fee_vault: COVEX_FEE_VAULT_HASH, ...seatFields };
  return {
    state,
    valueSompi: stakeSompi + GAS_SOMPI,
    gamesBody: {
      creator_pk: key,
      fee_bps: feeBps,
      stake_sompi: stakeSompi,
      move_window_daa: moveWindowDaa,
      ...(seatFields.commit ? { commit_hex: seatFields.commit } : {}),
    },
  };
}
