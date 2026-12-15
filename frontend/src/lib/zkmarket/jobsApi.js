// zkmarket/jobsApi.js - fetch wrappers over the FUTURE /zkmarket backend routes.
//
// THE ROUTES DO NOT EXIST IN PRODUCTION YET (docs/ZK-MARKET.md, rollout step 2):
// backend/src/zkmarket.rs reaches the box only at the owner's next gate-pass landing,
// while the frontend ships independently. Until that landing every call below 404s in
// production. That is a NORMAL state this module reports honestly, never an error to
// throw on: the UI renders the explainer ("the market opens with the next backend
// landing") instead of a dead feed.
//
// The degrade-honestly contract EVERY wrapper keeps:
//   - 404 or a network failure -> { available: false }
//     (the market-not-yet-open signal; a transport failure is indistinguishable from
//     the routes not having landed, so it takes the same honest signal)
//   - any other non-2xx        -> { available: true, ok: false, status[, error] }
//     (the routes exist; this particular call failed)
//   - 2xx                      -> { available: true, ...json }
// Nothing here throws for transport reasons.
//
// Paths are BARE backend paths through apiUrl() (lib/apiBase.js owns the /api prefix),
// the same rule every backend call in this tree follows.

import { apiUrl } from '../apiBase';
import { zkSuccessRefusal } from '../zkProofGate.js';

// The fixed marketplace fee in KAS, locked into the escrow together with the prover
// bounty at job creation (docs/ZK-MARKET.md, Economics). ONE constant, one source of
// truth: every surface that renders "Send to ZK Market (5 KAS)" imports this rather
// than re-typing the number.
export const MARKET_FEE_KAS = 5;

// Shared transport: fetch, then map the outcome onto the contract in the header.
async function marketFetch(path, init) {
  let res;
  try {
    res = await fetch(apiUrl(path), init);
  } catch {
    return { available: false };
  }
  if (res.status === 404) return { available: false };
  let body;
  try {
    body = await res.json();
  } catch {
    body = null; // a body-less 2xx (e.g. 204) is still an open market
  }
  if (!res.ok) {
    const out = { available: true, ok: false, status: res.status };
    if (body && typeof body === 'object' && body.error) out.error = body.error;
    return out;
  }
  return { available: true, ...(body && typeof body === 'object' ? body : {}) };
}

const postJson = (body) => ({
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body ?? {}),
});

/**
 * GET /zkmarket/jobs - the live job feed. Filters are optional and mirror the backend
 * query contract: state = open | proved | refunded | all.
 */
export function listJobs({ network, state, limit, offset } = {}) {
  const q = new URLSearchParams();
  if (network) q.set('network', network);
  if (state) q.set('state', state);
  if (limit != null) q.set('limit', String(limit));
  if (offset != null) q.set('offset', String(offset));
  const qs = q.toString();
  return marketFetch(`/zkmarket/jobs${qs ? `?${qs}` : ''}`);
}

/** GET /zkmarket/jobs/:id - job detail, incl. escrow state re-read from the node. */
export function getJob(id) {
  return marketFetch(`/zkmarket/jobs/${encodeURIComponent(String(id))}`);
}

/**
 * POST /zkmarket/jobs/:id/proof - permissionless proof submission
 * ({ proof_hex, public_inputs_hex[], prover_payout_addr }). The backend verifies the
 * Groth16 proof against the job's vk BEFORE storing or serving it; a 2xx here means
 * verified-off-chain, not settled on-chain (settlement is the consensus-gated escrow
 * spend, docs/ZK-MARKET.md).
 */
export function submitProof(_id, body) {
  // No constructed proof is on file. Do not POST, and do not treat a 2xx as
  // accepted. Empty, dummy, and any other bytes take the same refusal.
  const error = zkSuccessRefusal({ proof: body?.proof_hex ?? '' });
  return Promise.resolve({ available: true, ok: false, error });
}

/**
 * GET /zkmarket/jobs/:id/spend-plan?prover_addr=... - the proof-path spend assembled
 * through the existing prepare-spend machinery, so the prover's own wallet signs
 * non-custodially (the same signCovenantSpend flow /claim uses).
 */
export function getSpendPlan(id, proverAddr) {
  const q = new URLSearchParams({ prover_addr: String(proverAddr ?? '') });
  return marketFetch(`/zkmarket/jobs/${encodeURIComponent(String(id))}/spend-plan?${q.toString()}`);
}

/**
 * POST /zkmarket/jobs - create the job record from an ALREADY-DEPLOYED escrow (deploy
 * first via the non-custodial p2sh prepare/submit path with kind zk_market_escrow; the
 * backend verifies the deploy tx on-node before the job row exists, so a job cannot be
 * faked without locking funds).
 */
export function createJob(body) {
  return marketFetch('/zkmarket/jobs', postJson(body));
}
