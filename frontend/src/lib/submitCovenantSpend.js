// Only the server can check covenant inputs against node-sourced UTXOs.
// A successful engine replay and a node acceptance are separate verdicts.
import { apiUrl } from './apiBase.js';
import { readSpendJson } from './spendJson.js';
import { readP2shReply } from './p2shReply.js';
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
      const res = await fetchImpl(apiUrl(path), { ...options, redirect:'error', signal: controller.signal });
      if (path === '/covenant/p2sh/submit-signed') return readP2shReply(res);
      // Response.json() silently takes the last value of a duplicate key.
      // Keep other endpoints' schemas independent of covenant verdicts.
      if (path === '/covenant/broadcast' && typeof res.text === 'function') {
        const text = await res.text();
        try {
          return { ok: !!res.ok, status: res.status, body: readSpendJson(text, 64 * 1024) };
        } catch {
          return { ok:false, status:res.status, body:null, invalid:true };
        }
      }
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
// success. Keep the durable reservation and let the user check the local ID.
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

// A positive field cannot cancel contradictory evidence from another
// adapter. Optional flags, when present, must be explicit booleans.
function ambiguousReply(reply) {
  return ['unknown', 'outcomeUnknown', 'outcome_unknown', 'duplicate', 'contention', 'pending', 'reorged', 'evicted', 'replaced']
    .some(key => reply?.[key] !== undefined && reply[key] !== false) ||
    (reply?.network !== undefined && reply.network !== 'mainnet');
}

export function contradictoryReply(reply, checkOnly = false) {
  return ambiguousReply(reply) ||
    ['rejected','unavailable'].some(key => reply?.[key] !== undefined && reply[key] !== false) ||
    ['ok', 'success', 'checked', 'may_submit']
      .some(key => reply?.[key] !== undefined && reply[key] !== true) ||
    (reply?.status !== undefined && reply.status !== (checkOnly ? 'checked' : 'accepted')) ||
    ['is_accepted','isAccepted'].some(key => reply?.[key] !== undefined && reply[key] !== !checkOnly) ||
    Boolean(reply?.error || reply?.reason);
}

export function relayIds(reply) {
  return ['transactionId', 'transaction_id', 'tx_id', 'txid', 'txId', 'submitted_tx_id', 'submittedTxId']
    .map(key => reply?.[key]).filter(value => value != null);
}

export function possibleSubmission(reply) {
  return ambiguousReply(reply) || relayIds(reply).length > 0 ||
    ['submitted','accepted','isAccepted','is_accepted'].some(key => reply?.[key] !== undefined && reply[key] !== false) ||
    ['accepted','pending','submitted','unknown'].includes(reply?.status);
}

export function affirmativeCheck(reply) {
  return reply?.checked === true && reply.may_submit === true &&
    (reply.submitted === undefined || reply.submitted === false) &&
    (reply.accepted === undefined || reply.accepted === false) &&
    !relayIds(reply).length && !contradictoryReply(reply, true);
}

export async function submitCovenantSpend(body, options = {}) {
  const account = options.accountAddress;
  const wire = JSON.stringify(body);
  const snapshot = JSON.parse(wire);
  if (snapshot.network !== 'mainnet') throw new Error('Switch to Kaspa mainnet to submit this covenant.');
  if (snapshot.check_only !== undefined && typeof snapshot.check_only !== 'boolean') throw new Error('Invalid covenant check mode.');
  if (!snapshot.transaction?.inputs?.length || !snapshot.transaction.outputs?.length) throw new Error('Missing transaction inputs or outputs.');
  const check = snapshot.check_only === true;
  const id = transactionIdFor(snapshot);
  if (check) pendingChain.assertReplayAvailable(id, snapshot.transaction, account);
  const send = async () => {
    options.beforeDispatch?.();
    if (options.signal?.aborted) throw Object.assign(new Error('Submission cancelled before sending.'), {beforeDispatch:true});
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
    const allIds = relayIds(result);
    if (check) {
      // A reported submission takes priority over an expired check. The
      // journal must keep the original ID even when consent has expired.
      if (possibleSubmission(result) || (reply.invalid && status === 200)) {
        const error = uncertain(id);
        try {
          await pendingChain.quarantineCheck(id, snapshot.transaction, account);
        } catch (cause) {
          error.cause = cause;
          if (!cause?.outcomeUnknown) error.message += ' The browser could not save this receipt. Keep the ID.';
        }
        throw error;
      }
      // A suspended browser can receive the response before the timeout
      // callback runs. A check is never permission to send a stale spend.
      options.signal?.throwIfAborted();
      if (Date.now() >= deadline) throw new Error('The covenant check expired. Review the current inputs again.');
      pendingChain.assertReplayAvailable(id, snapshot.transaction, account);
      if (!ok || status !== 200 || !affirmativeCheck(result)) {
        throw Object.assign(new Error(reason), {httpStatus:status});
      }
      return result;
    }
    if (ambiguousReply(result)) throw uncertain(id);
    if (ok && status === 200 && result?.accepted === true && result.submitted === true && !contradictoryReply(result) &&
        ids.length && allIds.every(v => typeof v === 'string' && v.toLowerCase() === id)) {
      return { ...result, txid: id };
    }
    // A reply carrying an ID cannot be treated as a definitive refusal.
    // Keep every input reserved, even when a different ID is echoed.
    if (allIds.length || previouslySeen(verdict, id) || status===409 || status===504 ||
        (result?.status !== undefined && !['rejected', 'refused'].includes(result.status)) ||
        ['unavailable','success','ok','is_accepted','isAccepted'].some(key=>result?.[key]!==undefined && result[key]!==false)) {
      throw uncertain(id);
    }
    // Only the route's actual refusal shapes release an input. An upstream
    // gateway can synthesize negative booleans after losing the node reply.
    const hasReason = [result?.error, result?.reason].some(value => typeof value === 'string' && value.trim());
    const preflight = [200,400,422].includes(status) ||
      (status === 503 && result?.checked === false && result?.may_submit === false);
    if ((preflight && result?.submitted === false && result.accepted === false && (hasReason || affirmativeCheck(result))) ||
        (status === 400 && result?.submitted === true && result.accepted === false && hasReason)) {
      const err = Object.assign(new Error(reason), {nodeVerdict:true});
      if (isCollidedSpend(reason)) err.code = 'coin_moved';
      throw err;
    }
    throw uncertain(id);
  };
  return check ? send() : pendingChain.submit(id, snapshot.transaction, send, account);
}
