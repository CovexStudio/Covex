import { broadcastTransaction } from '../../../wallet/core/broadcast.js';
import { NOW_DAA_MAX_AGE_MS } from '../../composer/nowDaa.js';
import { chatCoins } from './tx.js';
import { readSpendJson } from '../../spendJson.js';
import { submitCovenantSpend } from '../../submitCovenantSpend.js';
// chat/net.js (chat stream). The Covex page's calls to the Covex index for chat: relay and index a
// chat transaction, read a room, relay a plain transaction (top up, sweep) and read a chat key's
// coins. The event id is the page's own, so a site can only ever reach its own event's chat.
import { apiUrl } from '../../apiBase.js';
import { encodeKaspaAddress } from '../../multiparty/kaspaAddress.js';
import { hexToBytes } from '../codec.js';
import { chatTimeout } from './deadline.js';

export const chatAddress = (xonly) => encodeKaspaAddress(hexToBytes(String(xonly).toLowerCase()));

async function json(r) { return r.json().catch(() => null); }

// backend/src/broadcast.rs read_utxos returns one complete mainnet array.
// A skipped output could make an in-use key appear safe to forget. Reject
// the whole observation on uncertainty, including mixed or bound outputs.
const MAX_COIN_BYTES = 2 * 1024 * 1024;
const READ_TIMEOUT_MS = 20_000;
// kaspa-consensus-core 2.1.0, constants.rs
const UNACCEPTED_DAA = '18446744073709551615';
const unavailable = () => new Error('Chat balance unavailable. Keep this key and check again.');
const fields = (value, names) => value !== null && typeof value === 'object' && !Array.isArray(value)
  && Object.keys(value).length === names.length && names.every(name => Object.hasOwn(value, name));

function decodeCoins(rows, address, key) {
  if (!Array.isArray(rows)) throw unavailable();
  // The shared spend validator checks exact sompi, supply, indexes and
  // duplicate outpoints. Only the node read can establish the key and score.
  const coins = chatCoins(rows.map(row => {
    if (!fields(row, ['address', 'outpoint', 'utxoEntry']) || row.address !== address ||
        !fields(row.outpoint, ['transactionId', 'index'])) throw unavailable();
    const { transactionId: txid, index } = row.outpoint;
    const entry = row.utxoEntry;
    if (entry?.isCoinbase === true) throw new Error('This chat key has coinbase funds. Keep the key for recovery.');
    if (entry?.covenantId != null) throw new Error('This chat key has a covenant output. Keep the key for recovery.');
    if (!fields(entry, ['amount', 'blockDaaScore', 'scriptPublicKey', 'isCoinbase']) ||
        entry.isCoinbase !== false || !fields(entry.scriptPublicKey, ['version', 'scriptPublicKey']) ||
        !Object.is(entry.scriptPublicKey.version, 0) || entry.scriptPublicKey.scriptPublicKey !== '20' + key + 'ac') {
      throw unavailable();
    }
    const { amount, blockDaaScore: daa } = entry;
    if (Object.is(index, -0) || typeof daa !== 'string' || daa === '0' || daa === UNACCEPTED_DAA) throw unavailable();
    return { txid, index, amount, daa };
  }));
  // The node does not promise a stable order. Select the same batch during
  // review and recheck, preserving every remaining output for the next one.
  return coins.sort((a, b) => {
    if (a.amount !== b.amount) return BigInt(a.amount) > BigInt(b.amount) ? -1 : 1;
    if (a.txid !== b.txid) return a.txid < b.txid ? -1 : 1;
    return a.index - b.index;
  });
}

async function coinResponse(response, signal) {
  signal.throwIfAborted();
  const { headers } = response;
  if (!response.ok || response.status !== 200 || response.redirected ||
      !/^application\/json(?:\s*;|$)/i.test(headers.get('content-type') || '') ||
      headers.has('content-range') || headers.has('link') || headers.has('warning') ||
      (headers.has('age') && headers.get('age') !== '0')) throw unavailable();
  if (headers.has('date')) {
    const age = Date.now() - Date.parse(headers.get('date'));
    if (!Number.isFinite(age) || Math.abs(age) >= NOW_DAA_MAX_AGE_MS) throw unavailable();
  }
  const reader = response.body.getReader();
  const cancel = () => { reader.cancel().catch(() => {}); };
  signal.addEventListener('abort', cancel, { once: true });
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let bytes = 0;
  let text = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > MAX_COIN_BYTES) throw unavailable();
      text += decoder.decode(value, { stream: true });
    }
    signal.throwIfAborted();
    if (headers.has('content-length') && !headers.has('content-encoding') &&
        headers.get('content-length') !== String(bytes)) throw unavailable();
    return readSpendJson(text + decoder.decode(), MAX_COIN_BYTES);
  } catch (error) {
    cancel();
    throw error;
  } finally {
    signal.removeEventListener('abort', cancel);
    reader.releaseLock();
  }
}

async function readChatCoins(fetchImpl, xonly) {
  if (typeof xonly !== 'string' || !/^[0-9a-f]{64}$/i.test(xonly)) throw unavailable();
  const key = xonly.toLowerCase();
  const controller = new AbortController();
  const started = Date.now();
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(unavailable()), READ_TIMEOUT_MS);
  });
  let address, rows;
  try {
    address = chatAddress(key);
    const request = fetchImpl(apiUrl('/address/' + encodeURIComponent(address) + '/utxos'), {
      headers: { accept: 'application/json' }, cache: 'no-store', credentials: 'omit',
      redirect: 'error', referrerPolicy: 'no-referrer', signal: controller.signal,
    });
    const read = Promise.resolve(request).then(response => coinResponse(response, controller.signal));
    rows = await Promise.race([read, timeout]);
    const elapsed = Date.now() - started;
    if (elapsed < 0 || elapsed >= READ_TIMEOUT_MS) throw unavailable();
  } catch {
    // Network and parser errors can contain the address or raw reply.
    throw unavailable();
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
  return decodeCoins(rows, address, key);
}

// The chat handler emits these errors before forwarding anything to a node.
// Unexpected or contradictory text leaves the durable reservation unresolved.
function chatRefused(status, {error,message}) {
  if (status === 429 && error === 'rate') return [
    'one message per second per chat key', '60 messages per 10 minutes per chat key',
    "this event's chat is busy, try again in a minute",
  ].includes(message);
  if (status===503) return error==='index_unavailable' && message==='The chat index is unavailable.';
  if (status === 404) return error === 'no_project' && message === 'No event with this id.';
  if (status !== 400) return false;
  switch (error) {
    case 'bad_event': return message === 'The event id is 64 hex characters.';
    case 'bad_payload': return message === 'The payload is not hex.';
    case 'other_event': return message === 'This message is tagged for another event.';
    case 'shape': return ['a chat transaction has 1 to 4 outputs', 'a chat key link must fund that chat key',
      'a chat message pays only back to its own chat key'].includes(message);
    case 'not_chat':
    case 'bad_tx': {
      const prefix = error === 'bad_tx' ? 'The transaction is not in the submit shape: ' : 'This is not a Covex chat message: ';
      return message.startsWith(prefix) && message.length > prefix.length && message.length <= 256 &&
        !/accepted|submitted|uncertain|duplicate|previously|mempool|unknown|pending|orphan|timeout|[a-f0-9]{64}/i.test(message.slice(prefix.length));
    }
    default: return false;
  }
}


export function chatApi(projectId, { fetchImpl = (...a) => globalThis.fetch(...a) } = {}) {
  // The chat route wraps a node verdict and appends an index sequence.
  // Unwrap only the documented envelopes. The shared relay owns the exact
  // snapshot, ID match, timeout, refusal classification and reservations.
  const send = async (body, { accountAddress, signal, beforeDispatch } = {}) => {
    if (body?.network !== 'mainnet' || !/^[0-9a-f]{64}$/i.test(projectId)) throw new Error('Review the mainnet chat event before sending.');
    let seq;
    const chatFetch = async (url, init) => {
      const response = await fetchImpl(url, init);
      const data = readSpendJson(await response.text(), 64 * 1024);
      const fields = Object.keys(data).sort().join(',');
      if (response.ok && response.status === 200 && data.ok === true &&
          ((fields === 'ok,seq,tx_id,txid' && Number.isSafeInteger(data.seq) && data.seq > 0) ||
           (fields === 'indexed,ok,tx_id,txid' && data.indexed === false))) {
        seq = data.indexed===false ? null : data.seq;
        const { ok, txid, tx_id } = data;
        return { ok:true, status:200, text:() => JSON.stringify({ ok, txid, tx_id }) };
      }
      if (!response.ok && data.ok === false && typeof data.message === 'string') {
        if (fields === 'error,message,ok,reply' && data.error === 'node' && data.message === data.reply?.error) {
          return { ok:false, status:response.status, text:() => JSON.stringify(data.reply) };
        }
        // These typed application errors occur before the route calls the
        // node. Translate to the common relay's explicit refusal format.
        if (fields === 'error,message,ok' && chatRefused(response.status,data)) {
          const reason = data.error === 'rate' ? 'Chat rate limit reached.' : 'Chat request declined.';
          return { ok:false, status:400, text:() => JSON.stringify({ error:reason + ' No transaction submitted.' }) };
        }
      }
      throw new Error('The chat relay returned an ambiguous response.');
    };
    const txid = await broadcastTransaction({ transaction:body.transaction }, {
      accountAddress, signal, beforeDispatch, fetchImpl:chatFetch, endpoints:[apiUrl(`/platform/chat/${projectId}/send`)],
    });
    return seq===null ? { txid, seq, indexed:false } : { txid, seq };
  };
  return {
    send,
    relay: (body, { accountAddress, signal, beforeDispatch } = {}) => submitCovenantSpend(body, { fetchImpl, accountAddress, signal, beforeDispatch }),
    list: async (room, after = 0, signal=chatTimeout(8000)) => {
      const r = await fetchImpl(apiUrl(`/platform/chat/${projectId}?room=${encodeURIComponent(room)}&after=${Number(after) || 0}&limit=500`), { signal, headers: { accept: 'application/json' }, cache: 'no-store' });
      if (!r.ok) throw new Error(`The chat index answered ${r.status}.`);
      return json(r);
    },
    summary: async () => {
      const r = await fetchImpl(apiUrl(`/platform/chat/${projectId}/summary`), { headers: { accept: 'application/json' }, cache: 'no-store', signal:chatTimeout(8000) });
      return r.ok ? json(r) : null;
    },
    utxos: xonly => readChatCoins(fetchImpl, xonly),
  };
}
