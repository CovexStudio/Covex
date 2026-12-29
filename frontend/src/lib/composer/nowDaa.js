// nowDaa.js - the live "network now" (virtual DAA score) source for the composer
// validation gate (plan I4).
//
// SOURCE OF TRUTH: the app's existing status feed, GET /api/status ->
// node_sync[network].tip_daa. That is the same plumbing EnforcedDeploy.jsx uses
// to place absolute timelocks ("Could not read the current chain DAA score"
// when absent) and the App.jsx LiveStatus footer polls for the mainnet-live
// signal. The backend side (node_status.rs) already carries its own honesty
// contract per network: `connected` flips false when the node has not served
// wRPC within 180 seconds, and a watchdog sets `stalled` when the tip freezes
// while the node still answers. This module honors BOTH signals and adds a
// client-side freshness stamp on top.
//
// FRESHNESS CONTRACT (fail-closed):
//   - a reading is 'live' only if the payload says connected, not stalled, and
//     a positive numeric tip_daa; anything else is 'unavailable' with a
//     user-facing reason (rendered verbatim in the degraded panel).
//   - every live reading carries fetchedAtMs; consumers must refuse readings
//     older than NOW_DAA_MAX_AGE_MS (isNowDaaUsable). The composer refreshes
//     every NOW_DAA_REFRESH_MS, well inside that window, so a healthy session
//     never goes stale; a throttled or offline tab degrades instead of
//     validating against an old clock.
// - fetchNowDaa NEVER throws: transport and parse failures are readings too
//     ('unavailable'), so the UI cannot mistake an exception for a verdict.
//
// Pure logic + injectable transport: tests drive fetchImpl/now directly, no
// global fetch mocking needed. No flag reads, no React.

import { apiUrl } from '../apiBase.js';
import { normalizeNetworkId } from '../kaspaNetworkIds.js';
import { safeUint, uint64 } from '../exactUint.js';

export const NOW_DAA_ENDPOINT = apiUrl('/status');

// Poll cadence for the composer's live reading. The App.jsx footer polls the
// same endpoint at 90s; validation deserves a tighter loop but stays gentle.
export const NOW_DAA_REFRESH_MS = 30_000;

// Refuse readings older than this. Two missed refresh cycles of headroom, and
// strictly inside the backend's own 180s "connected" freshness window, so we
// never trust a reading the server itself would no longer stand behind.
export const NOW_DAA_MAX_AGE_MS = 120_000;

// Match backend/src/node_status.rs and deploy/release_set.py. The scan clock
// only limits a lagging index. Both clocks are reported as whole seconds.
const MAX_LAG_DAA = 20_000;
const WATCH_SCAN_AFTER_DAA = 2_000;
const MAX_TIP_IDLE_SEC = 600;
const MAX_SCAN_IDLE_SEC = 300;

// The before-first-fetch reading. Distinct from 'unavailable' so the UI can
// say "waiting" instead of "failed", but every consumer treats it exactly as
// fail-closed (validation blocked).
export const NOW_DAA_PENDING = Object.freeze({ state: 'pending' });

const unavailable = (network, reason) => Object.freeze({ state: 'unavailable', reason, network });

const errText = (err) => String((err && err.message) || err);

/**
 * Interpret a /api/status payload for `network` into an honest reading:
 * { state: 'live', nowDaa, network, fetchedAtMs } or
 * { state: 'unavailable', reason, network }. Fail-closed on every gap.
 */
export function readNowDaaFromStatus(payload, network, fetchedAtMs) {
  network = normalizeNetworkId(network);
  if (!network || (payload?.network !== undefined && normalizeNetworkId(payload.network) !== network)) {
    return unavailable(network, 'The status feed does not match the selected network.');
  }
  const sync = payload && typeof payload === 'object' ? payload.node_sync : null;
  const e = sync && typeof sync === 'object' ? sync[network] : null;
  if (!e || typeof e !== 'object') {
    return unavailable(network, `the status feed has no node reading for ${network}`);
  }
  if (e.connected !== true || (payload.node_connected !== undefined && payload.node_connected !== true)) {
    const detail = e.last_error ? ` (${e.last_error})` : '';
    return unavailable(network, `the ${network} node is not connected${detail}`);
  }
  const age = safeUint(e.last_ok_age_secs);
  const recent = age === null ? '' : ' Last successful node read ' + age + ' seconds ago.';
  const behind = e.behind_daa === undefined ? 0 : safeUint(e.behind_daa);
  const frozen = e.tip_unchanged_secs === undefined ? 0 : safeUint(e.tip_unchanged_secs);
  const scanIdle = safeUint(e.scanned_unchanged_secs);
  if (e.stalled !== false) {
    return unavailable(network, `the ${network} node reading is stalled (${e.stall_reason || 'no recent updates'}).${recent}`);
  }
  // Newer backends report the release pairing separately from chain
  // progress. A cached or mixed response cannot turn either refusal into a
  // live reading. Older read-only feeds do not have these fields.
  let pairDeadline;
  if (payload.runtime_pair !== undefined || payload.submit_ready !== undefined ||
      e.chain_ready !== undefined || e.submit_policy !== undefined) {
    const pair = payload.runtime_pair;
    const observed = pair?.observed_at;
    const expires = pair?.expires_at;
    const scanned = safeUint(e.scanned_daa);
    const tip = safeUint(e.tip_daa);
    if (network !== 'mainnet' || payload.network !== network || payload.node_connected !== true ||
        payload.submit_ready !== true || scanIdle === null || e.stall_reason !== '' || e.last_error !== '' ||
        e.submit_policy !== 'covex.chain-observation.v1' || e.submit_ready !== true || e.chain_ready !== true ||
        pair?.schema !== 'covex.runtime-pair.v1' || pair.matched !== true || pair.reason !== 'matched' ||
        !Number.isSafeInteger(observed) || observed <= 0 || !Number.isSafeInteger(expires) ||
        !Number.isSafeInteger(fetchedAtMs) || observed * 1000 > fetchedAtMs ||
        age === null || scanned === null || scanned <= 0 || tip === null || scanned > tip ||
        e.behind_daa === undefined || behind !== tip - scanned || e.tip_unchanged_secs === undefined) {
      return unavailable(network, 'Waiting for verified node and software versions.' + recent);
    }
    // Runtime review and the 90-second sample are both exclusive at expiry.
    pairDeadline = Math.min(observed + 90, expires) * 1000 - 1;
    if (pairDeadline < fetchedAtMs) return unavailable(network, 'The node verification expired.' + recent);
  }
  if ((e.submit_ready !== undefined && e.submit_ready !== true) ||
      (e.last_error !== undefined && e.last_error !== '') || (e.stall_reason !== undefined && e.stall_reason !== '') ||
      behind === null || behind > MAX_LAG_DAA || frozen === null || frozen > MAX_TIP_IDLE_SEC ||
      (behind > WATCH_SCAN_AFTER_DAA && (scanIdle === null || scanIdle > MAX_SCAN_IDLE_SEC))) {
    return unavailable(network, 'Waiting for the node and indexer to catch up.' + recent);
  }
  const tip = safeUint(e.tip_daa);
  if (!Number.isFinite(tip) || tip <= 0) {
    return unavailable(network, `the ${network} node has not reported a chain tip yet`);
  }
  const sourceAge = e.last_ok_age_secs === undefined ? 0 : safeUint(e.last_ok_age_secs);
  if (sourceAge === null || sourceAge * 1000 >= NOW_DAA_MAX_AGE_MS) {
    return unavailable(network, 'The node reading is stale. Refresh to check the chain again.' + recent);
  }
  // A sample exactly at 600 or 300 remains valid for that second only.
  // Never reuse it until a later polling interval beyond either limit.
  const maxAge = fetchedAtMs + NOW_DAA_MAX_AGE_MS;
  const expiresAt = Math.min(maxAge - sourceAge * 1000, pairDeadline ?? Infinity,
    fetchedAtMs + (MAX_TIP_IDLE_SEC + 1 - frozen) * 1000 - 1,
    behind > WATCH_SCAN_AFTER_DAA ? fetchedAtMs + (MAX_SCAN_IDLE_SEC + 1 - scanIdle) * 1000 - 1 : Infinity);
  return Object.freeze({ state: 'live', nowDaa: tip, network, fetchedAtMs,
    ...(expiresAt < maxAge || pairDeadline !== undefined ? { expiresAt } : {}) });
}

/** May this reading feed validation right now? Live AND within the staleness
 * threshold. Anything else (pending, unavailable, unstamped, too old) is no. */
export function isNowDaaUsable(reading, atMs = Date.now()) {
  return (
    !!reading &&
    reading.state === 'live' &&
    Number.isFinite(reading.fetchedAtMs) &&
    Number.isSafeInteger(reading.nowDaa) && reading.nowDaa > 0 &&
    atMs >= reading.fetchedAtMs && atMs - reading.fetchedAtMs <= NOW_DAA_MAX_AGE_MS &&
    (reading.expiresAt === undefined || atMs <= reading.expiresAt)
  );
}

/**
 * Fetch the live reading for `network` from the existing status endpoint.
 * Resolves to a reading in every case; never rejects.
 */
async function readStatus(network, opts) {
  const { fetchImpl, now = Date.now, signal } = opts;
  const transport = fetchImpl || (typeof fetch === 'function' ? fetch : null);
  if (!transport) return unavailable(network, 'no fetch transport is available in this environment');
  let res;
  try {
    res = await transport(NOW_DAA_ENDPOINT, { signal, cache: 'no-store' });
  } catch (err) {
    return unavailable(network, `could not reach the node status feed (${errText(err)})`);
  }
  if (!res || res.ok !== true) {
    return unavailable(network, `the node status feed returned HTTP ${res && res.status ? res.status : 'error'}`);
  }
  let payload;
  try {
    payload = await res.json();
  } catch (err) {
    return unavailable(network, `the node status feed returned an unreadable response (${errText(err)})`);
  }
  if (opts.requireIdentity && (!payload?.network || payload.node_connected !== true ||
      payload.node_sync?.[normalizeNetworkId(network)]?.last_ok_age_secs === undefined)) {
    return unavailable(network, 'Cannot verify the network and age of the node reading.');
  }
  return readNowDaaFromStatus(payload, network, now());
}

/** Bound both the HTTP request and the body read. A suspended tab may resume after the deadline. */
export async function fetchNowDaa(network, opts = {}) {
  const net = normalizeNetworkId(network);
  const controller = new AbortController();
  const timedOut = unavailable(net, 'The chain status request expired. Check your connection and try again.');
  const cancelled = unavailable(net, 'The chain status request was cancelled.');
  const timeoutMs = 8000;
  const started = Date.now();
  let end;
  const stopped = new Promise((resolve) => { end = resolve; });
  const cancel = () => { end(cancelled); controller.abort(); };
  if (opts.signal?.aborted) return cancelled;
  opts.signal?.addEventListener('abort', cancel, { once: true });
  const timer = setTimeout(() => { end(timedOut); controller.abort(); }, timeoutMs);
  try {
    const read = await Promise.race([readStatus(net, { ...opts, signal: controller.signal }), stopped]);
    if (opts.signal?.aborted) return cancelled;
    const elapsed = Date.now() - started;
    if (elapsed < 0 || elapsed > timeoutMs) return timedOut;
    if (read.state === 'live' && read.expiresAt !== undefined) {
      const expiresAt = read.expiresAt - elapsed;
      if (expiresAt <= read.fetchedAtMs) return timedOut;
      return Object.freeze({ ...read, expiresAt });
    }
    return read;
  } finally {
    clearTimeout(timer);
    opts.signal?.removeEventListener('abort', cancel);
  }
}

/** Three outcomes because a missing or stale score cannot establish the state of a time lock. */
export function daaReached(reading, lock, atMs) {
  const bound = uint64(lock);
  if (bound === null || !isNowDaaUsable(reading, atMs)) return null;
  return BigInt(reading.nowDaa) >= bound;
}

export async function readChainTip(network, options) {
  const reading = await fetchNowDaa(network, { ...options, requireIdentity: true });
  if (!isNowDaaUsable(reading)) throw new Error(reading.reason || 'Chain status is unavailable.');
  return { daa: String(reading.nowDaa), at: reading.fetchedAtMs, ...(reading.expiresAt ? { expiresAt: reading.expiresAt } : {}) };
}
