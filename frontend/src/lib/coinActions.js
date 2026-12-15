// coinActions.js - what this browser last sent to a listed covenant coin, so its page can say
// "cancelled", "paid to the heir" or "sent, waiting for the node" instead of "Not in the live list"
// while the listing catches up. Only public facts (action, transaction id, amounts) are kept.

const STORE = 'covex.coinActions.v1';
const KEEP_MS = 14 * 86400 * 1000;
export const COIN_SENT_EVENT = 'covex:coin-sent';
/** How long a just-sent step counts as pending before the page falls back to the plain message. */
export const PENDING_MS = 3 * 60 * 1000;

// Kept in memory as well, so the page still knows within this tab when storage is off.
let memory = {};

function readAll() {
  try {
    if (typeof localStorage === 'undefined') return { ...memory };
    const o = JSON.parse(localStorage.getItem(STORE) || '{}');
    return o && typeof o === 'object' ? { ...memory, ...o } : { ...memory };
  } catch {
    return { ...memory };
  }
}

/** Remember one sent step. `plan` is the server plan the wallet signed (public data). */
export function rememberCoinAction(covenantId, { action, txId, plan, kind, now = Date.now() } = {}) {
  const id = String(covenantId || '').toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(id) || !action || !txId) return null;
  const outs = Array.isArray(plan?.outputs) ? plan.outputs : [];
  const ends = !plan?.successor;
  const rec = {
    action: String(action),
    kind: kind ? String(kind) : '',
    txId: String(txId).toLowerCase(),
    at: now,
    ends,
    // A step that ends the covenant pays the fee vault first (output 0) and the receiver second.
    feeSompi: ends && outs.length >= 2 ? Number(outs[0]?.value_sompi) || 0 : 0,
    paidSompi: ends && outs.length >= 2 ? Number(outs[1]?.value_sompi) || 0 : 0,
  };
  try {
    const all = readAll();
    for (const [k, v] of Object.entries(all)) if (!v || now - Number(v.at) > KEEP_MS) delete all[k];
    all[id] = rec;
    memory = all;
    if (typeof localStorage !== 'undefined') localStorage.setItem(STORE, JSON.stringify(all));
  } catch { /* private mode: the in-memory copy still serves this tab */ }
  try {
    if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
      window.dispatchEvent(new CustomEvent(COIN_SENT_EVENT, { detail: { covenantId: id, ...rec } }));
    }
  } catch { /* no window */ }
  return rec;
}

/** The remembered step for a covenant id, or null. */
export function lastCoinAction(covenantId) {
  const id = String(covenantId || '').toLowerCase();
  const rec = readAll()[id];
  return rec && rec.txId ? rec : null;
}

/**
 * What the page should say for a covenant id that is not in the live list:
 * 'ended' (cancel, trigger, payout went through), 'pending' (a step that keeps the coin
 * was sent in the last few minutes), or null (nothing known here).
 */
export function coinActionState(rec, now = Date.now()) {
  if (!rec) return null;
  if (rec.ends) return 'ended';
  return now - Number(rec.at) < PENDING_MS ? 'pending' : null;
}
