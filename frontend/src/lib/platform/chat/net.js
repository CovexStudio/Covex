import { submitCovenantSpend } from '../../submitCovenantSpend.js';
// chat/net.js (chat stream). The Covex page's calls to the Covex index for chat: relay and index a
// chat transaction, read a room, relay a plain transaction (top up, sweep) and read a chat key's
// coins. The event id is the page's own, so a site can only ever reach its own event's chat.
import { apiUrl } from '../../apiBase.js';
import { encodeKaspaAddress } from '../../multiparty/kaspaAddress.js';
import { hexToBytes } from '../codec.js';

export const chatAddress = (xonly) => encodeKaspaAddress(hexToBytes(String(xonly).toLowerCase()));

async function json(r) { return r.json().catch(() => null); }

export function chatApi(projectId, { fetchImpl = (...a) => globalThis.fetch(...a) } = {}) {
  const post = async (path, body) => {
    const r = await fetchImpl(apiUrl(path), { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify(body) });
    const out = await json(r);
    const txid = out?.txid || out?.tx_id || out?.transactionId || null;
    if (!r.ok || !txid) return { txid: null, error: String(out?.message || out?.error || `The index answered ${r.status}.`).slice(0, 300) };
    return { txid, seq: out?.seq ?? null };
  };
  return {
    send: (body) => post(`/platform/chat/${projectId}/send`, { transaction: body.transaction }),
    relay: (body) => submitCovenantSpend(body, { fetchImpl }),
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
