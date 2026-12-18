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
    const reason = String(result?.error || result?.reason || 'The server did not accept the covenant.').slice(0, 500);
    if (check) {
      if (!ok || result?.checked !== true || result?.may_submit !== true || result?.submitted === true ||
          result?.accepted === true || result?.error) throw new Error(reason);
      return result;
    }
    if (ok && result?.accepted === true && result.submitted === true && !result.error) {
      const ids = [result.transactionId, result.transaction_id, result.tx_id].filter(x => x != null);
      if (ids.length && ids.every(v => String(v).toLowerCase() === id)) return { ...result, txid: id };
    }
    if ((result?.submitted === false && result.accepted === false) ||
        (status === 400 && result?.accepted === false)) {
      const err = new Error(reason);
      if (isCollidedSpend(reason)) err.code = 'coin_moved';
      throw err;
    }
    throw uncertain(id);
  };
  return check ? send() : pendingChain.submit(id, snapshot.transaction, send);
}
