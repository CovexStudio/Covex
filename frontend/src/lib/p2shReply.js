import { readSpendJson } from './spendJson.js';

// Only this exact, duplicate-free rejection comes from the pre-dispatch
// freshness guard. Every other failure keeps the transaction reserved.
const FRESHNESS_REFUSAL = 'Chain freshness could not be verified. No transaction submitted. Refresh chain status before another attempt.';

export async function readP2shReply(res) {
  const ok = res.ok === true;
  const status = res.status;
  // A pre-parsed adapter cannot establish that the wire keys were unique.
  if (typeof res.text !== 'function') return { ok, status, body:await res.json() };
  const raw = await res.text();
  // Legacy success receipts include a floating-point locked_kas display
  // field. The caller verifies the exact sompi and local transaction ID.
  const body = JSON.parse(raw);
  if (ok && status === 200 && body?.error === FRESHNESS_REFUSAL &&
      body.success === false && body.accepted === false && body.submitted === false &&
      Object.keys(body).length === 4) {
    readSpendJson(raw, 1024);
    const refusal = Object.assign(new Error(FRESHNESS_REFUSAL), { nodeVerdict:true });
    return { ok, status, body, refusal };
  }
  return { ok, status, body };
}
