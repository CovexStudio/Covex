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
//   - fetchNowDaa NEVER throws: transport and parse failures are readings too
//     ('unavailable'), so the UI cannot mistake an exception for a verdict.
//
// Pure logic + injectable transport: tests drive fetchImpl/now directly, no
// global fetch mocking needed. No flag reads, no React.

import { apiUrl } from '../apiBase';

export const NOW_DAA_ENDPOINT = apiUrl('/status');

// Poll cadence for the composer's live reading. The App.jsx footer polls the
// same endpoint at 90s; validation deserves a tighter loop but stays gentle.
export const NOW_DAA_REFRESH_MS = 30_000;

// Refuse readings older than this. Two missed refresh cycles of headroom, and
// strictly inside the backend's own 180s "connected" freshness window, so we
// never trust a reading the server itself would no longer stand behind.
export const NOW_DAA_MAX_AGE_MS = 120_000;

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
  const sync = payload && typeof payload === 'object' ? payload.node_sync : null;
  const e = sync && typeof sync === 'object' ? sync[network] : null;
  if (!e || typeof e !== 'object') {
    return unavailable(network, `the status feed has no node reading for ${network}`);
  }
  if (e.connected !== true) {
    const detail = e.last_error ? ` (${e.last_error})` : '';
    return unavailable(network, `the ${network} node is not connected${detail}`);
  }
  if (e.stalled === true) {
    return unavailable(network, `the ${network} node reading is stalled (${e.stall_reason || 'no recent updates'})`);
  }
  const tip = Number(e.tip_daa);
  if (!Number.isFinite(tip) || tip <= 0) {
    return unavailable(network, `the ${network} node has not reported a chain tip yet`);
  }
  return Object.freeze({ state: 'live', nowDaa: tip, network, fetchedAtMs });
}

/** May this reading feed validation right now? Live AND within the staleness
 * threshold. Anything else (pending, unavailable, unstamped, too old) is no. */
export function isNowDaaUsable(reading, atMs = Date.now()) {
  return (
    !!reading &&
    reading.state === 'live' &&
    Number.isFinite(reading.fetchedAtMs) &&
    atMs - reading.fetchedAtMs <= NOW_DAA_MAX_AGE_MS
  );
}

/**
 * Fetch the live reading for `network` from the existing status endpoint.
 * Resolves to a reading in every case; never rejects.
 */
export async function fetchNowDaa(network, opts = {}) {
  const { fetchImpl, now = Date.now, signal } = opts;
  const transport = fetchImpl || (typeof fetch === 'function' ? fetch : null);
  if (!transport) return unavailable(network, 'no fetch transport is available in this environment');
  let res;
  try {
    res = await transport(NOW_DAA_ENDPOINT, { signal });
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
  return readNowDaaFromStatus(payload, network, now());
}
