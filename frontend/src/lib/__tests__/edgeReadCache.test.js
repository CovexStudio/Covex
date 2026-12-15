import { describe, it, expect } from 'vitest';
import { createEdgeReadPacer, CACHED_READ } from '../edgeReadPace.js';

const res = (status, body = '{"balance":1}', headers = {}) => new Response(body, { status, headers });

describe('balance and address reads', () => {
  it('caches only balance reads, never coin lists', () => {
    expect(CACHED_READ.test('/api/balance/kaspa:qq?network=mainnet')).toBe(true);
    expect(CACHED_READ.test('/api/address/kaspa%3Aqq/balance')).toBe(true);
    expect(CACHED_READ.test('/api/address/balances?addresses=a')).toBe(true);
    expect(CACHED_READ.test('/api/address/kaspa%3Aqq/utxos')).toBe(false);
  });
  it('shares one request between callers and serves a repeat from the short cache', async () => {
    let calls = 0;
    const p = createEdgeReadPacer({ fetchImpl: async () => { calls += 1; return res(200); } });
    const [a, b] = await Promise.all([p.pacedFetch('/api/balance/x'), p.pacedFetch('/api/balance/x')]);
    expect(await a.json()).toEqual({ balance: 1 });
    expect(await b.json()).toEqual({ balance: 1 });
    await p.pacedFetch('/api/balance/x');
    expect(calls).toBe(1);
  });
  it('backs off after a 429 and honours Retry-After', async () => {
    const waits = [];
    let calls = 0;
    const p = createEdgeReadPacer({
      schedule: (fn, ms) => { waits.push(ms); return setTimeout(fn, 0); },
      fetchImpl: async () => { calls += 1; return calls === 1 ? res(429, 'slow down', { 'retry-after': '3' }) : res(200); },
    });
    const r = await p.pacedFetch('/api/address/a/utxos');
    expect(r.status).toBe(200);
    expect(Math.max(...waits)).toBeGreaterThanOrEqual(2900);
  });
  it('does not cache a failed read', async () => {
    let calls = 0;
    const p = createEdgeReadPacer({ schedule: (fn) => setTimeout(fn, 0), fetchImpl: async () => { calls += 1; return res(404, '{}'); } });
    await p.pacedFetch('/api/balance/y');
    await p.pacedFetch('/api/balance/y');
    expect(calls).toBe(2);
  });
});
