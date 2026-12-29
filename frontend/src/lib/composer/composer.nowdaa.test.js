import { describe, it, expect, vi } from 'vitest';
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
  it('rejects a stale, unadvanced or lagged sample even when HTTP still reports connected', () => {
    for (const edit of [{ submit_ready:false }, { submit_ready:'true' }, { behind_daa:20_001 }, { tip_unchanged_secs:601 }]) {
      const reading = readNowDaaFromStatus(payload({ last_ok_age_secs:32, ...edit }), NET, 1000);
      expect(reading.state).toBe('unavailable');
      expect(reading.reason).toContain('32');
    }
    const current = payload({ submit_ready:true, last_ok_age_secs:0, tip_unchanged_secs:1, behind_daa:0 });
    expect(readNowDaaFromStatus(current, NET, 2000).state).toBe('live');
  });

  it('uses the earliest review or observation expiry and denies contradictory readiness', () => {
    const paired = {
      network: 'mainnet', node_connected: true, submit_ready: true,
      runtime_pair: { schema:'covex.runtime-pair.v1', matched:true, reason:'matched', observed_at:100, expires_at:500 },
      ...payload({ submit_policy:'covex.chain-observation.v1', submit_ready:true, chain_ready:true,
        last_ok_age_secs:2, behind_daa:78, tip_unchanged_secs:2, scanned_unchanged_secs:3 }, 'mainnet'),
    };
    const read = raw => readNowDaaFromStatus(raw, 'mainnet', 170000);
    const good = read(paired);
    expect(isNowDaaUsable(good, 189999)).toBe(true);
    expect(isNowDaaUsable(good, 190000)).toBe(false);
    const short = read({ ...paired, runtime_pair:{...paired.runtime_pair,expires_at:176} });
    expect(isNowDaaUsable(short, 175999)).toBe(true);
    expect(isNowDaaUsable(short, 176000)).toBe(false);
    for (const patch of [{ matched:false },{ matched:'true' },{ reason:'engine_mismatch' },{ schema:'other' },
      { observed_at:171 },{ observed_at:80 },{ expires_at:170 },{ expires_at:null }]) {
      const bad = read({ ...paired, runtime_pair:{...paired.runtime_pair,...patch} });
      expect(bad.state).toBe('unavailable');
      expect(bad.reason).toContain('2 seconds');
    }
    for (const patch of [{ submit_ready:false },{ runtime_pair:undefined },{ runtime_pair:null }]) {
      expect(read({ ...paired, ...patch }).state).toBe('unavailable');
    }
    for (const patch of [{ chain_ready:false },{ submit_ready:false },{ scanned_daa:12_345_679 },{ behind_daa:0 }]) {
      const bad = read({ ...paired, node_sync:{mainnet:{...paired.node_sync.mainnet,...patch}} });
      expect(bad.state).toBe('unavailable');
    }
  });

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

describe('chain observation expiry under a healthy HTTP response', () => {
  const at = 1_800_000_000_000;
  const sample = (changes = {}) => ({
    network:'mainnet', node_connected:true, submit_ready:true,
    runtime_pair:{schema:'covex.runtime-pair.v1', matched:true, reason:'matched', observed_at:at/1000, expires_at:at/1000+300},
    ...payload({ submit_policy:'covex.chain-observation.v1', submit_ready:true, chain_ready:true,
      last_ok_age_secs:2, tip_daa:5501, scanned_daa:3500, behind_daa:2001,
      tip_unchanged_secs:2, scanned_unchanged_secs:2, ...changes }, 'mainnet'),
  });
  const read = changes => readNowDaaFromStatus(sample(changes), 'mainnet', at);

  it.each([
    { scanned_unchanged_secs:301 }, { scanned_unchanged_secs:-1 }, { scanned_unchanged_secs:null },
    { scanned_unchanged_secs:undefined }, { scanned_unchanged_secs:0.1 }, { scanned_unchanged_secs:true },
    { stall_reason:'node_tip_frozen' }, { last_error:'untrusted source' },
    { stall_reason:undefined }, { last_error:undefined },
  ])('refuses incomplete or contradictory chain evidence %# %o', changes => {
    const bad = read(changes);
    expect(bad.state).toBe('unavailable');
    expect(bad.reason).toContain('2 seconds');
    expect(bad.reason).not.toContain('untrusted source');
  });

  it.each([
    [{ tip_unchanged_secs:600 }, 1],
    [{ scanned_unchanged_secs:300 }, 1],
    [{ scanned_unchanged_secs:299 }, 2],
    [{ tip_unchanged_secs:598, scanned_unchanged_secs:299 }, 2],
    [{ scanned_unchanged_secs:900, scanned_daa:3501, behind_daa:2000 }, 90],
  ])('expires at the first overdue second for %j', (changes, seconds) => {
    const data = read(changes);
    expect(isNowDaaUsable(data, at + seconds * 1000 - 1)).toBe(true);
    expect(isNowDaaUsable(data, at + seconds * 1000)).toBe(false);
  });

  it('counts transport delay against the remaining scan window', async () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValueOnce(at).mockReturnValue(at + 1200);
    try {
      const reading = await fetchNowDaa('mainnet', { now: () => at + 1200,
        fetchImpl:async () => ({ ok:true, json:async () => sample({scanned_unchanged_secs:300}) }) });
      expect(reading.state).toBe('unavailable');
    } finally { clock.mockRestore(); }
  });

  it('retains older inspection feeds but rejects an overdue or unexplained index lag', () => {
    const legacy = changes => readNowDaaFromStatus(payload(changes), NET, at);
    expect(legacy({}).state).toBe('live');
    expect(legacy({behind_daa:2001,scanned_unchanged_secs:301}).state).toBe('unavailable');
    expect(legacy({behind_daa:2001}).state).toBe('unavailable');
    expect(legacy({behind_daa:2000,scanned_unchanged_secs:301}).state).toBe('live');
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
