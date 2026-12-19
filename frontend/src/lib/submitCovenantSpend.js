// Only the server can check covenant inputs against node-sourced UTXOs.
// A successful engine replay and a node acceptance are separate verdicts.
import { apiUrl } from './apiBase.js';
import { transactionIdFor } from '../wallet/core/broadcast.js';
import { pendingChain } from '../wallet/core/pendingChain.js';
import { isCollidedSpend } from '../wallet/core/collidedSpend.js';

export async function requestJson(path, options = {}, { signal, fetchImpl = globalThis.fetch, timeoutMs = 20000 } = {}) {
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 120000) throw new Error('Invalid request timeout.');
  const controller = new AbortController();
  const cancel = () => controller.abort(signal.reason);
  const timedOut = new Error('Covex did not respond in time.');
  const timer = setTimeout(() => controller.abort(timedOut), timeoutMs);
  const stopped = new Promise((_, reject) => {
    controller.signal.addEventListener('abort', () => reject(controller.signal.reason), { once: true });
  });
  if (signal?.aborted) cancel();
  else signal?.addEventListener('abort', cancel, { once: true });
  try {
    const response = async () => {
      controller.signal.throwIfAborted();
      const res = await fetchImpl(apiUrl(path), { ...options, signal: controller.signal });
      const body = await res.json().catch(() => null);
      return { ok: !!res.ok, status: res.status, body };
    };
    return await Promise.race([response(), stopped]);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', cancel);
  }
}

// A node can reject *this attempt* because a previous attempt is already
// known. Rusty Kaspa mining/errors/src/mempool.rs distinguishes this from
// another transaction spending an input. An error string is never proof of
// success. Keep the timed reservation and let the user check the local ID.
function previouslySeen(reason, id) {
  const text = reason.toLowerCase();
  return text.includes(`transaction ${id} is already in the mempool`) ||
    text.includes(`transaction ${id} was already accepted by the consensus`) ||
    text.includes(`orphan transaction ${id} is already in the orphan pool`) ||
    text.includes(`already spent by transaction ${id} in the mempool`);
}

function uncertain(txid) {
  const err = new Error(`The network did not confirm the submission. Check transaction ${txid} before retrying. It may already have been sent.`);
  err.txid = txid;
  err.outcomeUnknown = true;
  return err;
}

export async function submitCovenantSpend(body, options = {}) {
  const wire = JSON.stringify(body);
  const snapshot = JSON.parse(wire);
  if (snapshot.network !== 'mainnet') throw new Error('Switch to Kaspa mainnet to submit this covenant.');
  if (snapshot.check_only !== undefined && typeof snapshot.check_only !== 'boolean') throw new Error('Invalid covenant check mode.');
  if (!snapshot.transaction?.inputs?.length || !snapshot.transaction.outputs?.length) throw new Error('Missing transaction inputs or outputs.');
  const check = snapshot.check_only === true;
  const id = transactionIdFor(snapshot);
  if (check) pendingChain.assertAvailable(snapshot.transaction.inputs);
  const send = async () => {
    options.signal?.throwIfAborted();
    const deadline = Date.now() + (options.timeoutMs ?? 20000);
    let reply;
    try {
      reply = await requestJson('/covenant/broadcast', {
        method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' }, body: wire,
      }, options);
    } catch (error) {
      if (check) throw error;
      throw uncertain(id);
    }
    const { ok, status, body: result } = reply;
    const verdict = String(result?.error || result?.reason || 'The server did not accept the covenant.');
    const reason = verdict.slice(0, 500);
    const ids = [result?.transactionId, result?.transaction_id, result?.tx_id].filter(x => x != null);
    const aliases = [result?.txid, result?.submitted_tx_id].filter(x => x != null);
    const allIds = [...ids, ...aliases];
    const ambiguous = result?.outcomeUnknown === true || result?.outcome_unknown === true;
    if (check) {
      // A suspended browser can receive the response before the timeout
      // callback runs. A check is never permission to send a stale spend.
      options.signal?.throwIfAborted();
      if (Date.now() >= deadline) throw new Error('The covenant check expired. Review the current inputs again.');
      pendingChain.assertAvailable(snapshot.transaction.inputs);
      if (ambiguous || allIds.length || result?.submitted === true || result?.accepted === true) throw uncertain(id);
      if (!ok || result?.checked !== true || result?.may_submit !== true ||
          (result.submitted !== undefined && result.submitted !== false) ||
          (result.accepted !== undefined && result.accepted !== false) || result.error || result.reason) throw new Error(reason);
      return result;
    }
    if (ambiguous) throw uncertain(id);
    if (ok && result?.accepted === true && result.submitted === true && !result.error && !result.reason &&
        result.checked !== false && result.may_submit !== false &&
        ids.length && allIds.every(v => typeof v === 'string' && v.toLowerCase() === id)) {
      return { ...result, txid: id };
    }
    // A reply carrying an ID cannot be treated as a definitive refusal.
    // Keep every input reserved, even when a different ID is echoed.
    if (allIds.length || previouslySeen(verdict, id)) throw uncertain(id);
    if ((result?.submitted === false && result.accepted === false) ||
        (status === 400 && result?.submitted === true && result.accepted === false && (result.error || result.reason))) {
      const err = new Error(reason);
      if (isCollidedSpend(reason)) err.code = 'coin_moved';
      throw err;
    }
    throw uncertain(id);
  };
  return check ? send() : pendingChain.submit(id, snapshot.transaction, send);
}
