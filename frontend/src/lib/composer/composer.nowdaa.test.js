import { describe, it, expect } from 'vitest';
import {
  NOW_DAA_ENDPOINT,
  NOW_DAA_REFRESH_MS,
  NOW_DAA_MAX_AGE_MS,
  NOW_DAA_PENDING,
  readNowDaaFromStatus,
  isNowDaaUsable,
  fetchNowDaa,
} from './nowDaa';
import { apiUrl } from '../apiBase';

// Plan I4: the live "network now" (virtual DAA score) source for the
// validation gate. The reading comes from the app's EXISTING status feed
// (GET /api/status -> node_sync[network].tip_daa, the same plumbing
// EnforcedDeploy.jsx and the App.jsx LiveStatus footer already poll); this
// module adds the honest freshness contract on top. Every failure path must
// yield an 'unavailable' reading with a user-facing reason - never a number
// we cannot stand behind, never a throw the UI could mistake for a verdict.

const NET = 'testnet-12';

const entry = (over = {}) => ({
  connected: true,
  tip_daa: 12_345_678,
  scanned_daa: 12_345_600,
  stalled: false,
  stall_reason: '',
  last_error: '',
  ...over,
});
const payload = (over = {}, net = NET) => ({ node_sync: { [net]: entry(over) } });

describe('nowDaa: reading the existing /api/status node_sync shape', () => {
  it('pins the endpoint to the status feed the app already uses, via the shared API base', () => {
    // The literal '/api/status' was replaced by apiUrl('/status'): callers pass the BARE backend
    // path and lib/apiBase.js owns the prefix (VITE_API_BASE, default '/api'). With no
    // VITE_API_BASE set - the case under vitest - that resolves to the same '/api/status' URL,
    // so this still pins the real wire endpoint, not just the helper call.
    expect(NOW_DAA_ENDPOINT).toBe(apiUrl('/status'));
    expect(NOW_DAA_ENDPOINT).toBe('/api/status');
  });

  it('a connected, unstalled node with a positive tip yields a live reading', () => {
    const r = readNowDaaFromStatus(payload(), NET, 1_000);
    expect(r).toEqual({ state: 'live', nowDaa: 12_345_678, network: NET, fetchedAtMs: 1_000 });
  });

  it('fails closed when the payload has no reading for the selected network', () => {
    for (const bad of [null, undefined, 42, {}, { node_sync: null }, { node_sync: {} }, payload({}, 'mainnet')]) {
      const r = readNowDaaFromStatus(bad, NET, 0);
      expect(r.state, JSON.stringify(bad)).toBe('unavailable');
      expect(r.reason).toContain(NET);
      expect(r).not.toHaveProperty('nowDaa');
    }
  });

  it('fails closed when the node is not connected, surfacing the node error', () => {
    const r = readNowDaaFromStatus(payload({ connected: false, last_error: 'wRPC timeout' }), NET, 0);
    expect(r.state).toBe('unavailable');
    expect(r.reason).toMatch(/not connected/);
    expect(r.reason).toContain('wRPC timeout');
  });

  it('fails closed when the server watchdog reports the reading stalled', () => {
    const r = readNowDaaFromStatus(payload({ stalled: true, stall_reason: 'node_tip_frozen' }), NET, 0);
    expect(r.state).toBe('unavailable');
    expect(r.reason).toContain('node_tip_frozen');
  });

  it('fails closed on a missing, zero, or non-numeric tip (never fabricates a DAA)', () => {
    for (const tip of [0, -5, undefined, null, 'not-a-number', NaN]) {
      const r = readNowDaaFromStatus(payload({ tip_daa: tip }), NET, 0);
      expect(r.state, `tip_daa=${String(tip)}`).toBe('unavailable');
      expect(r).not.toHaveProperty('nowDaa');
    }
  });
});

describe('nowDaa: fetchNowDaa transport (injected fetch, no real network)', () => {
  it('fetches the pinned endpoint and stamps fetchedAtMs from the injected clock', async () => {
    const calls = [];
    const fetchImpl = async (url, opts) => {
      calls.push({ url, opts });
      return { ok: true, status: 200, json: async () => payload() };
    };
    const r = await fetchNowDaa(NET, { fetchImpl, now: () => 777 });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(NOW_DAA_ENDPOINT);
    expect(r).toEqual({ state: 'live', nowDaa: 12_345_678, network: NET, fetchedAtMs: 777 });
  });

  it('returns unavailable (never throws) when the transport rejects', async () => {
    const r = await fetchNowDaa(NET, { fetchImpl: async () => { throw new Error('offline'); } });
    expect(r.state).toBe('unavailable');
    expect(r.reason).toContain('offline');
  });

  it('returns unavailable on a non-OK HTTP status, naming the status', async () => {
    const r = await fetchNowDaa(NET, { fetchImpl: async () => ({ ok: false, status: 503, json: async () => ({}) }) });
    expect(r.state).toBe('unavailable');
    expect(r.reason).toContain('503');
  });

  it('returns unavailable when the body is not readable JSON', async () => {
    const r = await fetchNowDaa(NET, {
      fetchImpl: async () => ({ ok: true, status: 200, json: async () => { throw new Error('bad json'); } }),
    });
    expect(r.state).toBe('unavailable');
    expect(r.reason).toContain('bad json');
  });
});

describe('nowDaa: freshness contract (staleness threshold)', () => {
  it('a live reading is usable up to exactly NOW_DAA_MAX_AGE_MS and no longer', () => {
    const r = readNowDaaFromStatus(payload(), NET, 10_000);
    expect(isNowDaaUsable(r, 10_000)).toBe(true);
    expect(isNowDaaUsable(r, 10_000 + NOW_DAA_MAX_AGE_MS)).toBe(true);
    expect(isNowDaaUsable(r, 10_000 + NOW_DAA_MAX_AGE_MS + 1)).toBe(false);
  });

  it('pending and unavailable readings are never usable', () => {
    expect(isNowDaaUsable(NOW_DAA_PENDING, 0)).toBe(false);
    expect(isNowDaaUsable({ state: 'unavailable', reason: 'x', network: NET }, 0)).toBe(false);
    expect(isNowDaaUsable(null, 0)).toBe(false);
    expect(isNowDaaUsable(undefined, 0)).toBe(false);
  });

  it('a live-shaped reading without a numeric fetch stamp is not usable (fail-closed)', () => {
    expect(isNowDaaUsable({ state: 'live', nowDaa: 5, network: NET }, 0)).toBe(false);
    expect(isNowDaaUsable({ state: 'live', nowDaa: 5, network: NET, fetchedAtMs: NaN }, 0)).toBe(false);
  });

  it('the contract is coherent: refresh beats staleness, staleness beats the server freshness window', () => {
    // Poll faster than the reading can go stale, and refuse readings the
    // BACKEND itself would no longer call fresh (node_status.rs uses 180s).
    expect(NOW_DAA_REFRESH_MS).toBeGreaterThan(0);
    expect(NOW_DAA_REFRESH_MS).toBeLessThan(NOW_DAA_MAX_AGE_MS);
    expect(NOW_DAA_MAX_AGE_MS).toBeLessThanOrEqual(180_000);
  });
});
