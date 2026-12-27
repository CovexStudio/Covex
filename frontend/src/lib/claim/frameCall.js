// frameCall.js (covexstudio ). One generic covenant call asked for by a
// creator's own site UI (the sandboxed creator frame, bridge message COVENANT_CALL), for ANY
// compiled SilverScript covenant: call one entry of one covenant coin, keep the coin in the
// covenant with new state, pay out, and start new covenants in the same call (spawn outputs,
// KIP-20 genesis authorized by the called coin). Nothing here is written for one game or event.
//
// Safety, in order:
//   * the frame only names the covenant, the entry, the values and the outputs; the host builds the
//     transaction from the covenant's own compiled code (POST /api/compile) and the live coin;
//   * the connected wallet ALWAYS pays the network fee, so every call opens the wallet review that
//     shows each output before it signs (a frame can never move anything without that tap);
//   * the server engine replays the signed transaction (check_only) and only an accepted one is sent;
//   * the redeem used must hash to the live coin's address, or nothing is built.
import { walletSignEntries } from '../p2shSignInputs.js';
import { buildCallPlan, encodeState, redeemWithState, tightCallFee } from './claimCall.js';
import { bytesToHex, p2shAddressOf, scriptHashOf } from './claimModel.js';
import { ADDRESS_VERSION, decodeKaspaAddress } from '../multiparty/kaspaAddress.js';
import { rememberRedeem, recallRedeem } from './liveRedeem.js';
import * as gamePlay from '../gamePlay.js';
import { apiUrl } from '../apiBase';
import { recordGenesisDeploy } from '../genesisDeployRecord.js';

export const FRAME_CALL_MAX_OUTPUTS = 8;
export const FRAME_CALL_MAX_SOURCE = 200_000;
/** The fee coin must leave at least this much change (the network refuses tiny outputs). */
export const FEE_COIN_CHANGE_SOMPI = 5_000_000n;

const HEX32 = /^[0-9a-f]{64}$/;
const HEX = /^([0-9a-f]{2})+$/;
const ADDR = /^kaspa:[a-z0-9]{40,120}$/;
const NAME = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;

/** KAS text or number to sompi; sompi wins when both are given. */
export function amountOf(o, i) {
  if (o?.sompi != null && o.sompi !== '') {
    const t = String(o.sompi).trim();
    if (!/^\d+$/.test(t)) throw new Error(`Output ${i + 1}: sompi must be a whole number.`);
    return BigInt(t);
  }
  const t = String(o?.kas ?? '').trim();
  if (!/^\d+(\.\d{1,8})?$/.test(t)) throw new Error(`Output ${i + 1} needs an amount in KAS (at most 8 decimals).`);
  const [w, f = ''] = t.split('.');
  return BigInt(w) * 100000000n + BigInt((f + '00000000').slice(0, 8));
}

const cleanSource = (s, what) => {
  const t = String(s ?? '');
  if (!t.trim()) throw new Error(`${what} needs its SilverScript source.`);
  if (t.length > FRAME_CALL_MAX_SOURCE) throw new Error(`${what} source is too large.`);
  return t;
};
const cleanArgs = (a) => (Array.isArray(a) ? a.slice(0, 64) : []);

/** Validate a COVENANT_CALL message into a plain request, or throw a sentence. */
export function readFrameCall(d) {
  if (!d || typeof d !== 'object') throw new Error('The call request is empty.');
  const t = d.target && typeof d.target === 'object' ? d.target : {};
  const covenantId = String(t.covenantId || '').trim().toLowerCase();
  const address = String(t.address || '').trim().toLowerCase();
  const redeemHex = String(t.redeemHex || '').trim().toLowerCase();
  if (!HEX32.test(covenantId) && !ADDR.test(address)) throw new Error('Name the covenant to call: target.covenantId (32 bytes hex) or target.address (kaspa:p...).');
  if (redeemHex && !HEX.test(redeemHex)) throw new Error('target.redeemHex must be hex.');
  const entry = String(d.entry || '').trim();
  if (!NAME.test(entry)) throw new Error('Name the entry to call.');
  const outputs = Array.isArray(d.outputs) ? d.outputs : [];
  if (!outputs.length || outputs.length > FRAME_CALL_MAX_OUTPUTS) throw new Error(`A call has 1 to ${FRAME_CALL_MAX_OUTPUTS} outputs.`);
  let rests = 0;
  const outs = outputs.map((o, i) => {
    if (!o || typeof o !== 'object') throw new Error(`Output ${i + 1} is empty.`);
    const rest = o.rest === true;
    if (rest) rests += 1;
    const sompi = rest ? null : amountOf(o, i);
    if (sompi != null && sompi <= 0n) throw new Error(`Output ${i + 1} needs an amount above zero.`);
    if (o.spawn) {
      if (rest) throw new Error(`Output ${i + 1}: a new covenant needs a fixed amount.`);
      const r = String(o.redeemHex || '').trim().toLowerCase();
      if (r && !HEX.test(r)) throw new Error(`Output ${i + 1}: redeemHex must be hex.`);
      return { kind: 'spawn', sompi, group: String(o.group ?? 'a').slice(0, 16), redeemHex: r, source: r ? '' : cleanSource(o.source, `Output ${i + 1}`), constructorArgs: cleanArgs(o.constructorArgs) };
    }
    if (o.keep) {
      const state = o.state && typeof o.state === 'object' ? o.state : {};
      return { kind: 'keep', sompi, rest, state };
    }
    const to = String(o.to || o.address || '').trim().toLowerCase();
    if (!ADDR.test(to)) throw new Error(`Output ${i + 1} needs a kaspa: address.`);
    return { kind: 'pay', sompi, rest, to };
  });
  if (rests > 1) throw new Error('Only one output can take the rest of the coin.');
  const fields = Array.isArray(d.stateFields) ? d.stateFields.slice(0, 64).map((f) => ({ name: String(f?.name || ''), type: String(f?.type || '') })) : [];
  if (fields.some((f) => !NAME.test(f.name) || !f.type)) throw new Error('stateFields are [{ name, type }] in the order the contract declares them.');
  if (outs.some((o) => o.kind === 'keep') && !fields.length) throw new Error('An output that stays in the covenant needs stateFields to write its new state.');
  const n = (v, what) => { const x = Number(v ?? 0); if (!Number.isInteger(x) || x < 0) throw new Error(`${what} must be a whole number.`); return x; };
  return {
    target: { covenantId: HEX32.test(covenantId) ? covenantId : '', address: ADDR.test(address) ? address : '', redeemHex },
    source: cleanSource(d.source, 'The covenant'),
    constructorArgs: cleanArgs(d.constructorArgs),
    entry,
    values: d.values && typeof d.values === 'object' ? d.values : {},
    stateFields: fields,
    outputs: outs,
    lockTime: n(d.lockTime, 'lockTime'),
    sequence: n(d.sequence, 'sequence'),
  };
}

async function getJson(path, fetchImpl) {
  const r = await fetchImpl(apiUrl(path), { headers: { accept: 'application/json' }, cache: 'no-store' });
  const body = await r.json().catch(() => null);
  return { ok: !!r.ok, status: r.status, body };
}

/** The live coin of a covenant: the coin Covex follows for its id, else the largest coin at its address. */
export async function resolveCoin(target, { fetchImpl = globalThis.fetch } = {}) {
  let recorded = null;
  if (target.covenantId) {
    const { ok, body } = await getJson(`/covenant-coin/${target.covenantId}`, fetchImpl);
    const c = ok && body?.success !== false ? body?.current_coin : null;
    if (c && c.unspent !== false && HEX32.test(String(c.tx_id || '').toLowerCase())) {
      recorded = { tx_id: String(c.tx_id).toLowerCase(), index: Number(c.index || 0), value_sompi: Number(c.value_sompi), address: String(c.address || ''), covenant_id: target.covenantId, redeem_hex: String(c.redeem_hex || '').toLowerCase(), daa: '0' };
      if (!target.address || target.address === recorded.address) return recorded;
    }
  }
  const addr = target.address || recorded?.address;
  if (!addr) throw new Error('Covex follows no live coin for that covenant id yet. Pass target.address of its current coin.');
  const { ok, body } = await getJson(`/address/${encodeURIComponent(addr)}/utxos`, fetchImpl);
  if (!ok) throw new Error('The index did not return this covenant coin. Try again in a moment.');
  const rows = (Array.isArray(body) ? body : [])
    .filter((r) => !target.covenantId || String(r?.utxoEntry?.covenantId || '').toLowerCase() === target.covenantId)
    .sort((a, b) => Number(b?.utxoEntry?.amount || 0) - Number(a?.utxoEntry?.amount || 0));
  const row = rows[0];
  if (!row) throw new Error('This covenant holds no coin right now, so there is nothing to call.');
  return {
    tx_id: String(row.outpoint.transactionId).toLowerCase(), index: Number(row.outpoint.index || 0), value_sompi: Number(row.utxoEntry.amount),
    address: addr, covenant_id: row.utxoEntry.covenantId ? String(row.utxoEntry.covenantId).toLowerCase() : '', redeem_hex: '', daa: String(row.utxoEntry.blockDaaScore || '0'),
  };
}

/** The first candidate script whose P2SH address is the coin's address, or ''. */
export function redeemForCoin(coinAddress, candidates) {
  for (const c of candidates) {
    const r = String(c || '').toLowerCase();
    if (r && HEX.test(r) && p2shAddressOf(scriptHashOf(r)) === coinAddress) return r;
  }
  return '';
}

/**
 * Build the unsigned plan for a read request. compile(source, ctorArgs) -> { redeemHex, entries, span }.
 * Returns { plan, coin, redeem, fee }.
 */
export async function planFrameCall(req, { compile, fetchImpl = globalThis.fetch, storage } = {}) {
  const coin = await resolveCoin(req.target, { fetchImpl });
  const comp = await compile(req.source, req.constructorArgs);
  const redeem = redeemForCoin(coin.address, [req.target.redeemHex, coin.redeem_hex, recallRedeem(scriptHashOfAddress(coin.address), storage), comp.redeemHex]);
  if (!redeem) throw new Error('The script of this covenant coin is not known here. Pass target.redeemHex of its current script (the host returns it after every call).');
  const entry = (comp.entries || []).find((e) => e.name === req.entry);
  if (!entry) throw new Error(`The entry ${req.entry} is not in the compiled script.`);
  const outputs = [];
  for (const [i, o] of req.outputs.entries()) {
    if (o.kind === 'spawn') {
      const r = o.redeemHex || (await compile(o.source, o.constructorArgs)).redeemHex;
      outputs.push({ spawn: true, group: o.group, sompi: o.sompi, redeemHex: r });
    } else if (o.kind === 'keep') {
      if (!comp.span) throw new Error(`Output ${i + 1}: this covenant keeps no state, so it cannot stay with new state.`);
      const st = encodeState(req.stateFields, o.state);
      outputs.push({ keep: true, rest: o.rest, sompi: o.sompi ?? 1n, redeemHex: redeemWithState(redeem, comp.span, st) });
    } else {
      outputs.push({ address: o.to, rest: o.rest, sompi: o.sompi ?? 1n });
    }
  }
  const ri = outputs.findIndex((o) => o.rest);
  if (ri >= 0) {
    const others = outputs.reduce((s, o, j) => (j === ri ? s : s + BigInt(o.sompi)), 0n);
    const rest = BigInt(coin.value_sompi) - others;
    if (rest <= 0n) throw new Error(`Nothing is left for output ${ri + 1} after the other outputs.`);
    outputs[ri] = { ...outputs[ri], sompi: rest };
  }
  const total = outputs.reduce((s, o) => s + BigInt(o.sompi), 0n);
  if (total > BigInt(coin.value_sompi)) throw new Error('The outputs hold more than this covenant coin. Lower them.');
  const plan = buildCallPlan({ entry, redeemHex: redeem, coin, values: req.values, outputs, covenantId: coin.covenant_id, lockTime: req.lockTime, sequence: req.sequence });
  const fee = tightCallFee(plan, { walletInputs: 1, changeOutputs: 1 });
  return { plan, coin, redeem, fee };
}

/** The script hash a kaspa:p address pays to, or ''. */
export function scriptHashOfAddress(address) {
  try {
    const d = decodeKaspaAddress(String(address || '').trim().toLowerCase());
    return d.version === ADDRESS_VERSION.SCRIPT_HASH ? bytesToHex(d.payload) : '';
  } catch { return ''; }
}

const txIdOf = (b) => String(b?.transaction_id || b?.transactionId || b?.tx_id || b?.txid || b?.submitted_tx_id || '').toLowerCase();

/**
 * Run one frame call end to end: plan, wallet review and signature, engine check, send.
 * deps: { wallet: { address, signTransactionInputs }, xonly, compile, fetchImpl, storage, gp, onStage }
 * Resolves { ok, txid, fee_sompi, next, spawned } or { ok: false, stage, error }.
 */
export async function runFrameCall(req, deps) {
  const { wallet, xonly, compile, fetchImpl = globalThis.fetch, storage, onStage = () => {}, game = 'Covenant call' } = deps || {};
  const gp = { ...gamePlay, ...(deps?.gp || {}) };
  const me = String(wallet?.address || '');
  if (!me || !HEX32.test(String(xonly || ''))) return { ok: false, stage: 'wallet', error: 'Connect Covex Wallet first. It pays the network fee and shows the call before it signs.' };
  let planned;
  try {
    onStage('building');
    planned = await planFrameCall(req, { compile, fetchImpl, storage });
  } catch (e) {
    return { ok: false, stage: 'build', error: String(e?.message || e) };
  }
  const { plan, coin, fee } = planned;
  try {
    const coins = await gp.fetchWalletCoins(me, xonly, fetchImpl);
    const feeCoin = gp.pickCoin(coins, fee + FEE_COIN_CHANGE_SOMPI);
    if (!feeCoin) return { ok: false, stage: 'fee', error: `Your wallet needs one coin of at least ${Number(fee + FEE_COIN_CHANGE_SOMPI) / 1e8} KAS to pay the network fee and keep its change.` };
    const r = gp.spendRequest(plan, { coins: [feeCoin], xonly, coinCovenantId: coin.covenant_id || undefined, coinDaaScore: coin.daa, game, networkFee: Number(fee) });
    onStage('signing');
    const signed = await wallet.signTransactionInputs(r.txJsonString, walletSignEntries(r.options.signInputs), { covexReview: r.options.covexReview });
    onStage('checking');
    const check = gp.spendBroadcastBody(plan, signed, { txJsonString: r.txJsonString, xonly, address: me, checkOnly: true });
    const verdict = gp.verdictOf(await gp.postJson('/covenant/broadcast', check, fetchImpl, { accountAddress: me }));
    if (!verdict.accepted) return { ok: false, stage: 'refused', error: `The engine refused it, so nothing was sent. ${verdict.reason}` };
    onStage('sending');
    const body = { ...check }; delete body.check_only;
    const reply = await gp.postJson('/covenant/broadcast', body, fetchImpl, { accountAddress: me });
    if (!reply.ok || reply.body?.submitted === false || reply.body?.error) return { ok: false, stage: 'send', error: String(reply.body?.reason || reply.body?.error || 'The node did not take it.') };
    const txid = txIdOf(reply.body);
    const keepAt = plan.outputs.findIndex((o) => o.covenant && o.redeem_hex && !o.spawn);
    const next = keepAt >= 0 ? { tx_id: txid, index: keepAt, address: p2shAddressOf(plan.outputs[keepAt].script_public_key_hex.slice(4, 68)), redeem_hex: plan.outputs[keepAt].redeem_hex, value_sompi: plan.outputs[keepAt].value_sompi, covenant_id: coin.covenant_id } : null;
    if (next) {
      rememberRedeem(next.redeem_hex, storage);
      if (coin.covenant_id && HEX32.test(txid)) {
        // Best effort: tell Covex where the covenant went (it re-checks on its node). A covenant
        // Covex has no record of answers 404 and the frame keeps following it by address.
        gp.postJson(`/covenant-coin/${coin.covenant_id}/observe`, { tx_id: txid, index: keepAt }, fetchImpl).catch(() => {});
      }
    }
    // tell Covex about every covenant this call started, so GET /covenant-coin/:id, observe
    // and the successor keeper follow it for every visitor (the server proves the parent's spend;
    // it is never listed on Explore on its own). Not awaited: the reply to the frame never waits on it.
    const record = typeof deps?.record === 'function' ? deps.record : recordGenesisDeploy;
    const spawned = (plan.spawned || []).map((s) => {
      rememberRedeem(s.redeem_hex, storage);
      if (HEX32.test(txid)) Promise.resolve().then(() => record({ genesisTxId: txid, outpointIndex: s.output_index, redeemHex: s.redeem_hex })).catch(() => {});
      return { covenant_id: s.covenant_id, tx_id: txid, index: s.output_index, address: p2shAddressOf(s.script_hash), redeem_hex: s.redeem_hex, value_sompi: s.value_sompi };
    });
    return { ok: true, txid, fee_sompi: fee.toString(), next, spawned };
  } catch (e) {
    return { ok: false, stage: 'wallet', error: String(e?.message || e) };
  }
}

/** COVENANT_COIN_GET: the live coin of a covenant (by id or address) with its script when known. */
export async function readFrameCoin(d, { fetchImpl = globalThis.fetch, storage } = {}) {
  const covenantId = String(d?.covenantId || '').trim().toLowerCase();
  const address = String(d?.address || '').trim().toLowerCase();
  if (!HEX32.test(covenantId) && !ADDR.test(address)) throw new Error('Pass covenantId (32 bytes hex) or address (kaspa:p...).');
  const coin = await resolveCoin({ covenantId: HEX32.test(covenantId) ? covenantId : '', address: ADDR.test(address) ? address : '' }, { fetchImpl });
  const known = redeemForCoin(coin.address, [coin.redeem_hex, recallRedeem(scriptHashOfAddress(coin.address), storage)]);
  return { ...coin, redeem_hex: known || '' };
}
