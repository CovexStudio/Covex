// receiptSync.js - get a deposit receipt into the server's per-event list (covexx, receipt fix).
//
// POST /events/templates/{kind}/instances/{id}/receipts answers 409 "That receipt coin is not
// unspent on chain." until the deposit is in the node's UTXO set, which is a few seconds after
// broadcast. Posting once right after broadcast therefore lost every receipt, and the keyless
// payout sender only pays or releases receipts the server lists. These helpers retry.
import { postJson } from './gamePlay.js';
import { loadReceipts } from './eventSteps.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** POST until the server takes it (2xx), refuses it for good (4xx other than 409/429) or time runs out. */
export async function postUntilOnChain(path, body, { tries = 40, delayMs = 3000, post = postJson, wait = sleep } = {}) {
  let last = null;
  for (let i = 0; i < tries; i += 1) {
    try { last = await post(path, body); } catch (e) { last = { ok: false, status: 0, body: { error: String(e?.message || e) } }; }
    if (last?.ok && last.body?.success !== false) return last;
    const s = Number(last?.status || 0);
    if (s >= 400 && s < 500 && s !== 409 && s !== 429 && s !== 408) return last;
    if (i < tries - 1) await wait(delayMs);
  }
  return last;
}

export const receiptPath = (kind, covenantId) => `/events/templates/${kind}/instances/${covenantId}/receipts`;
export const receiptBody = (r) => ({ tx_id: r.tx_id, index: Number(r.index ?? 1), value_sompi: Number(r.value_sompi), redeem_hex: r.redeem_hex });

/** Receipts saved in this browser for an instance that the server row does not list yet. */
export function unlistedReceipts(row, saved = loadReceipts(row?.covenant_id)) {
  const listed = new Set((row?.receipts || []).map((r) => `${r.tx_id}:${Number(r.index ?? 1)}`));
  return saved.filter((r) => r?.tx_id && r?.redeem_hex && !r.submitted_tx_id && !listed.has(`${r.tx_id}:${Number(r.index ?? 1)}`));
}

/** Register each unlisted saved receipt once (one try each); returns how many the server took. */
export async function syncSavedReceipts(kind, row, { post = postJson, saved } = {}) {
  if (!kind || !row?.covenant_id) return 0;
  let took = 0;
  for (const r of unlistedReceipts(row, saved ?? loadReceipts(row.covenant_id))) {
    try {
      const res = await post(receiptPath(kind, row.covenant_id), receiptBody(r));
      if (res?.ok && res.body?.success !== false) took += 1;
    } catch { /* offline: the next page load tries again */ }
  }
  return took;
}
