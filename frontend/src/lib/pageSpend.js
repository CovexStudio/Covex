// Spend rails for a hosted covenant website. A button on the page either spends
// this coin with Covex Wallet, or it says why that path stays closed.
//
// Public parimutuel settlement, KIP-10 bound payouts, and ticket buys stay closed.
// binary_oracle_select YES/NO/refund, relative/absolute timelock, hashlock, HTLC,
// channel, deadman, timedecay, singlesig, and a parimutuel ticket refund are the
// on-page money paths.

export const PAGE_SPEND_CLOSED = Object.freeze({
  pari_settle: 'This page will not broadcast a market settlement. Return the ticket after it ages.',
  pay_listed: 'Pay list stays closed until Kaspa output binding is on.',
  refresh_lock: 'A refreshing lock stays closed until Kaspa output binding is on.',
  resolver_settle: 'This page has no resolver co-sign. It will not settle that path.',
  pool_claim: 'A pooled claim is not offered from this page.',
  pool_concede: 'A pooled concede is not offered from this page.',
  cosign: 'Several keys sign together in Recover. This page cannot assemble the threshold.',
});

export function pageSpendClosedReason(toolId) {
  const id = String(toolId || '');
  return Object.hasOwn(PAGE_SPEND_CLOSED, id) ? PAGE_SPEND_CLOSED[id] : '';
}

export function sleepMs(ms) {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

export function describeMissingP2shUtxo(liveUtxos, expectedTxId, expectedIndex) {
  const list = Array.isArray(liveUtxos) ? liveUtxos : [];
  const tx = String(expectedTxId || '').toLowerCase();
  const idx = Number(expectedIndex);
  const exact = list.find((u) => String(u.txid || '').toLowerCase() === tx && Number(u.index) === idx);
  if (exact) {
    return 'Kaspa has the coin. Covex has not listed it yet. Wait a few seconds and press the button again.';
  }
  if (list.length > 0) {
    return 'Kaspa lists a coin at this lock, but not the output this page recorded. Wait for the funding transaction to land, then press the button again.';
  }
  return 'Kaspa does not list a coin at this lock. If you just funded it, wait a few seconds and press the button again. If it is already spent, there is nothing left to claim.';
}

/** The coin this page should spend: the recorded outpoint when it is still live, otherwise the largest remaining UTXO at the lock. */
export function pickSpendOutpoint(liveUtxos, expectedTxId, expectedIndex) {
  const list = Array.isArray(liveUtxos) ? liveUtxos : [];
  const tx = String(expectedTxId || '').split(':')[0].toLowerCase();
  const idx = Number(expectedIndex);
  const exact = list.find((u) => String(u.txid || '').toLowerCase() === tx && Number(u.index) === idx);
  if (exact) {
    return {
      txid: String(exact.txid).toLowerCase(),
      index: Number(exact.index),
      exact: true,
    };
  }
  let best = null;
  for (const row of list) {
    const id = String(row?.txid || '').toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(id)) continue;
    let amount = 0n;
    try { amount = BigInt(row.amountSompi ?? row.amount ?? 0); } catch { amount = 0n; }
    if (!best || amount > best.amount) {
      best = { txid: id, index: Number(row.index) || 0, amount };
    }
  }
  if (!best) return null;
  return { txid: best.txid, index: best.index, exact: false };
}
