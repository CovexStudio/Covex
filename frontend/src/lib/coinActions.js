import { uint64 } from './exactUint.js';

// Local history records a submitted plan. Confirmation and the active
// outpoint must be verified independently before another action.
function storedAmount(value) {
  const amount = uint64(value);
  if (amount === null) return null;
  return amount <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(amount) : String(amount);
}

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
  if (!/^[0-9a-f]{64}$/.test(id) || !action ||
      typeof txId !== 'string' || !/^[0-9a-f]{64}$/i.test(txId)) return null;
  const outs = Array.isArray(plan?.outputs) ? plan.outputs : [];
  const ends = !plan?.successor;
  const rec = {
    action: String(action),
    network: 'mainnet',
    kind: kind ? String(kind) : '',
    txId: String(txId).toLowerCase(),
    at: now,
    ends,
    // A step that ends the covenant pays the fee vault first (output 0) and the receiver second.
    feeSompi: ends && outs.length >= 2 ? storedAmount(outs[0]?.value_sompi) : null,
    paidSompi: ends && outs.length >= 2 ? storedAmount(outs[1]?.value_sompi) : null,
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
 * Classify the submitted plan for older callers. 'ended' means the plan
 * has no successor. This hint never establishes settlement or releases a lock.
 */
export function coinActionState(rec, now = Date.now()) {
  if (!rec) return null;
  if (rec.ends) return 'ended';
  return now - Number(rec.at) < PENDING_MS ? 'pending' : null;
}
