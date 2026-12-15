// The deploy record for a bound genesis coin.
//
// After a covenant-id (version 1) genesis is accepted by the node, the wallet that sent it tells
// Covex once: POST /covenant/p2sh/record-genesis-deploy. The server reads the coin from its own
// node, takes the creator from the public index, and only then writes the deploy record. The node
// and the index trail the broadcast by a few seconds, so the first answers are often "not yet".
// This module asks again, with a growing wait, until the server says yes, says no for good, or the
// time is up. It never signs and never moves KAS. A failure here never undoes the genesis.
import { apiUrl } from './apiBase.js';

export const RECORD_GENESIS_PATH = '/covenant/p2sh/record-genesis-deploy';
// Milliseconds between tries. The live node and index took about 7 seconds to catch up in the mainnet proofs.
// grokbot3 CS-30 R4: two longer waits at the end, so a slow index (409 not yet, 503 index 404) still lands.
export const RECORD_BACKOFF_MS = Object.freeze([1500, 2500, 4000, 6000, 8000, 10000, 12000, 15000, 20000]);
export const RECORD_TOTAL_MS = RECORD_BACKOFF_MS.reduce((n, x) => n + x, 0);

// Answers the server gives that will not change by waiting: the record is wrong, not early.
const FINAL_409 = /successor|already recorded|different covenant|not a genesis/i;

/** 'done' | 'retry' | 'stop' for one server answer. */
export function classifyRecordReply(status, body) {
  const s = Number(status) || 0;
  if (s === 200 && body && body.success === true) return 'done';
  if (s === 400 || s === 401 || s === 403 || s === 404 || s === 413 || s === 422) return 'stop';
  if (s === 409) return FINAL_409.test(String(body?.error || '')) ? 'stop' : 'retry';
  return 'retry'; // 0 (no answer), 429, 5xx and anything unexpected: the node or index may be behind
}

async function defaultPost(path, body) {
  const res = await fetch(apiUrl(path), { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify(body) });
  const out = await res.json().catch(() => null);
  return { ok: !!res.ok, status: res.status, body: out };
}

/**
 * Record a bound genesis coin as a deploy.
 * Resolves { ok, attempts, status, error, record }. Never throws.
 */
export async function recordGenesisDeploy({
  genesisTxId, outpointIndex = 0, redeemHex, post = defaultPost,
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)), backoff = RECORD_BACKOFF_MS, onTry = null,
} = {}) {
  const tx = String(genesisTxId || '').trim().toLowerCase();
  const redeem = String(redeemHex || '').trim().toLowerCase().replace(/^0x/, '');
  if (!/^[0-9a-f]{64}$/.test(tx)) return { ok: false, attempts: 0, status: 0, error: 'There is no transaction id to record.', record: null };
  if (!/^(?:[0-9a-f]{2})+$/.test(redeem)) return { ok: false, attempts: 0, status: 0, error: 'There is no script to record.', record: null };
  const body = { genesis_tx_id: tx, outpoint_index: Number(outpointIndex) || 0, redeem_hex: redeem };
  let last = { status: 0, error: '' };
  let attempts = 0;
  for (let i = 0; i <= backoff.length; i += 1) {
    let reply;
    try {
      reply = await post(RECORD_GENESIS_PATH, body);
    } catch (e) {
      reply = { status: 0, body: { error: String(e?.message || 'No answer from the server.') } };
    }
    attempts = i + 1;
    const verdict = classifyRecordReply(reply?.status, reply?.body);
    if (typeof onTry === 'function') { try { onTry({ attempt: i + 1, status: Number(reply?.status) || 0, verdict }); } catch { /* a listener must not stop the record */ } }
    if (verdict === 'done') return { ok: true, attempts: i + 1, status: 200, error: '', record: reply.body };
    last = { status: Number(reply?.status) || 0, error: String(reply?.body?.error || '') };
    if (verdict === 'stop' || i === backoff.length) break;
    await sleep(backoff[i]);
  }
  return { ok: false, attempts, status: last.status, error: last.error, record: null };
}

/** Plain words for the person, from a recordGenesisDeploy result. */
export function recordMessage(result) {
  if (result?.ok) return 'Deploy record saved. Publish its page from this wallet and it appears on Explore while its coin is unspent.';
  const why = String(result?.error || '').trim();
  const status = Number(result?.status) || 0;
  if (status === 409 && /successor|not a genesis/i.test(why)) return 'Covex did not save a deploy record. This coin was made from another covenant coin, so it is a successor, not a deploy.';
  if (status === 409 && /already recorded/i.test(why)) return 'Covex did not save a deploy record. Another deploy already has this covenant id.';
  if (status === 400 || status === 404) return `Covex did not save a deploy record. ${why || 'The server refused the request.'}`;
  return `It is on Kaspa, but Covex has not saved the deploy record yet${why ? ` (${why.replace(/\.$/, '')})` : ''}. Nothing was lost. You can try again.`;
}
