import { broadcastTransaction } from '../../../wallet/core/broadcast.js';
import { readSpendJson } from '../../spendJson.js';
import { submitCovenantSpend } from '../../submitCovenantSpend.js';
// chat/net.js (chat stream). The Covex page's calls to the Covex index for chat: relay and index a
// chat transaction, read a room, relay a plain transaction (top up, sweep) and read a chat key's
// coins. The event id is the page's own, so a site can only ever reach its own event's chat.
import { apiUrl } from '../../apiBase.js';
import { encodeKaspaAddress } from '../../multiparty/kaspaAddress.js';
import { hexToBytes } from '../codec.js';

export const chatAddress = (xonly) => encodeKaspaAddress(hexToBytes(String(xonly).toLowerCase()));

async function json(r) { return r.json().catch(() => null); }

// The chat handler emits these errors before forwarding anything to a node.
// Unexpected or contradictory text leaves the durable reservation unresolved.
function chatRefused(status, {error,message}) {
  if (status === 429 && error === 'rate') return [
    'one message per second per chat key', '60 messages per 10 minutes per chat key',
    "this event's chat is busy, try again in a minute",
  ].includes(message);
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
  const send = async (body, { accountAddress } = {}) => {
    if (body?.network !== 'mainnet' || !/^[0-9a-f]{64}$/i.test(projectId)) throw new Error('Review the mainnet chat event before sending.');
    let seq;
    const chatFetch = async (url, init) => {
      const response = await fetchImpl(url, init);
      const data = readSpendJson(await response.text(), 64 * 1024);
      const fields = Object.keys(data).sort().join(',');
      if (response.ok && response.status === 200 && data.ok === true &&
          fields === 'ok,seq,tx_id,txid' && Number.isSafeInteger(data.seq) && data.seq > 0) {
        seq = data.seq;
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
      accountAddress, fetchImpl:chatFetch, endpoints:[apiUrl(`/platform/chat/${projectId}/send`)],
    });
    return { txid, seq };
  };
  return {
    send,
    relay: (body, { accountAddress } = {}) => submitCovenantSpend(body, { fetchImpl, accountAddress }),
    list: async (room, after = 0) => {
      const r = await fetchImpl(apiUrl(`/platform/chat/${projectId}?room=${encodeURIComponent(room)}&after=${Number(after) || 0}&limit=500`), { headers: { accept: 'application/json' }, cache: 'no-store' });
      if (!r.ok) throw new Error(`The chat index answered ${r.status}.`);
      return json(r);
    },
    summary: async () => {
      const r = await fetchImpl(apiUrl(`/platform/chat/${projectId}/summary`), { headers: { accept: 'application/json' }, cache: 'no-store' });
      return r.ok ? json(r) : null;
    },
    utxos: async (xonly) => {
      const r = await fetchImpl(apiUrl(`/address/${encodeURIComponent(chatAddress(xonly))}/utxos`), { headers: { accept: 'application/json' }, cache: 'no-store' });
      if (!r.ok) throw new Error('The index did not return the chat key coins.');
      const rows = await json(r);
      const spk = `20${String(xonly).toLowerCase()}ac`;
      return (Array.isArray(rows) ? rows : []).filter((x) => String(x?.utxoEntry?.scriptPublicKey?.scriptPublicKey ?? '').toLowerCase() === spk && !x?.utxoEntry?.isCoinbase).map((x) => ({
        txid: String(x?.outpoint?.transactionId || ''), index: Number(x?.outpoint?.index ?? 0), amount: String(x?.utxoEntry?.amount ?? '0'), daa: String(x?.utxoEntry?.blockDaaScore ?? '0'),
      }));
    },
  };
}
