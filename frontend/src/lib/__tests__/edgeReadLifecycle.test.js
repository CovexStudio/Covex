import { afterEach, describe, expect, it, vi } from 'vitest';
import { createEdgeReadPacer, READ_CACHE_MS } from '../edgeReadPace.js';

const response = (status = 200, value = 'ok', headers) => new Response(JSON.stringify({ value }), { status, headers });
const paid = '/api/paid-status?address=first&network=mainnet';
afterEach(() => vi.useRealTimers());

describe('Explorer shared reads', () => {
  it.each([paid, '/api/covenants?network=mainnet', '/api/covenants/abc', '/api/terminal-config/abc%3A0'])('shares concurrent reads only for %s', async (url) => {
    const fetchImpl = vi.fn(async () => response());
    const p = createEdgeReadPacer({ fetchImpl });
    const [a, b] = await Promise.all([p.pacedFetch(url), p.pacedFetch(url)]);
    expect(await a.json()).toEqual(await b.json());
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    await p.pacedFetch(url);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('keeps filters, networks, credentials, explicit fresh reads and UTXOs separate', async () => {
    const fetchImpl = vi.fn(async () => response());
    const p = createEdgeReadPacer({ fetchImpl, burst: 12 });
    const balance = '/api/balance/abc';
    await Promise.all([
      p.pacedFetch(paid), p.pacedFetch(paid.replace('first', 'second')), p.pacedFetch(paid.replace('mainnet', 'testnet')),
      p.pacedFetch(balance), p.pacedFetch(balance, { cache: 'no-store' }), p.pacedFetch(balance, { headers: { accept: 'application/json' } }),
      p.pacedFetch('/api/address/abc/utxos'), p.pacedFetch('/api/address/abc/utxos'),
    ]);
    expect(fetchImpl).toHaveBeenCalledTimes(8);
  });

  it('releases listeners on completion and cancelling one observer leaves the other alive', async () => {
    let finish;
    const fetchImpl = vi.fn(() => new Promise((resolve) => { finish = resolve; }));
    const p = createEdgeReadPacer({ fetchImpl });
    const first = new AbortController();
    const second = new AbortController();
    const remove = vi.spyOn(second.signal, 'removeEventListener');
    const one = p.pacedFetch(paid, { signal: first.signal });
    const two = p.pacedFetch(paid, { signal: second.signal });
    first.abort();
    await expect(one).rejects.toMatchObject({ name: 'AbortError' });
    expect(fetchImpl.mock.calls[0][1].signal.aborted).toBe(false);
    finish(response());
    expect((await two).ok).toBe(true);
    expect(remove).toHaveBeenCalledWith('abort', expect.any(Function));
  });

  it('aborts the last active subscriber and a same-URL replacement gets a fresh response', async () => {
    const fetchImpl = vi.fn().mockImplementationOnce((_, { signal }) => new Promise((_, reject) => {
      signal.addEventListener('abort', () => reject(new DOMException('cancelled', 'AbortError')));
    })).mockResolvedValueOnce(response(200, 'new'));
    const p = createEdgeReadPacer({ fetchImpl });
    const ctrl = new AbortController();
    const job = p.pacedFetch(paid, { signal: ctrl.signal });
    await Promise.resolve();
    ctrl.abort();
    await expect(job).rejects.toMatchObject({ name: 'AbortError' });
    expect(fetchImpl.mock.calls[0][1].signal.aborted).toBe(true);
    expect(await (await p.pacedFetch(paid)).json()).toEqual({ value: 'new' });
  });

  it('does not retain private, failed or malformed balance payloads even with HTTP 200', async () => {
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(Response.json({ balance: 1 }, { headers: { 'cache-control': 'private, no-store' } }))
      .mockResolvedValueOnce(Response.json({ error: 'failed', balance: 0 }))
      .mockResolvedValueOnce(new Response('invalid'))
      .mockResolvedValueOnce(Response.json({ balance: 2 }));
    const p = createEdgeReadPacer({ fetchImpl });
    for (let i = 0; i < 3; i += 1) await p.pacedFetch('/api/balance/a');
    expect(await (await p.pacedFetch('/api/balance/a')).json()).toEqual({ balance: 2 });
    expect(fetchImpl).toHaveBeenCalledTimes(4);
  });

  it('never serves an expired or aborted balance cache hit', async () => {
    vi.useFakeTimers();
    const fetchImpl = vi.fn(async () => Response.json({ balances: [] }));
    const p = createEdgeReadPacer({ fetchImpl });
    const url = '/api/address/balances?addresses=a,b';
    await p.pacedFetch(url);
    await expect(p.pacedFetch(url, { signal: AbortSignal.abort() })).rejects.toMatchObject({ name: 'AbortError' });
    await vi.advanceTimersByTimeAsync(READ_CACHE_MS);
    await p.pacedFetch(url);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });
});

describe('edge backpressure', () => {
  it('applies Retry-After to jobs already queued and avoids a retry burst', async () => {
    vi.useFakeTimers();
    const fetchImpl = vi.fn().mockResolvedValueOnce(response(429, 'busy', { 'Retry-After': '2' })).mockImplementation(async () => response());
    const p = createEdgeReadPacer({ burst: 1, ratePerSec: 5, fetchImpl });
    const both = Promise.all([p.pacedFetch(paid), p.pacedFetch('/api/covenants')]);
    await vi.advanceTimersByTimeAsync(1999);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(200);
    expect((await both).every((r) => r.ok)).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('returns a final throttle honestly and never retries a write', async () => {
    vi.useFakeTimers();
    const fetchImpl = vi.fn(async () => response(429, 'busy'));
    const p = createEdgeReadPacer({ fetchImpl });
    const read = p.pacedFetch(paid);
    await vi.advanceTimersByTimeAsync(5000);
    const out = await read;
    expect(out.status).toBe(429);
    expect(await out.json()).toEqual({ value: 'busy' });
    expect(fetchImpl).toHaveBeenCalledTimes(3);
    const post = p.pacedFetch(paid, { method: 'POST' });
    await vi.advanceTimersByTimeAsync(7000);
    expect((await post).status).toBe(429);
    expect(fetchImpl).toHaveBeenCalledTimes(4);
  });

  it('bounds queue size, expires waiting jobs and removes cancelled work immediately', async () => {
    vi.useFakeTimers();
    const p = createEdgeReadPacer({ burst: 1, ratePerSec: 1, maxQueued: 1, maxQueueMs: 100 });
    await p.scheduleRead(() => true);
    const run = vi.fn();
    const ctrl = new AbortController();
    const first = p.scheduleRead(run, { signal: ctrl.signal });
    await expect(p.scheduleRead(run)).rejects.toMatchObject({ name: 'ReadQueueBusy' });
    ctrl.abort();
    await expect(first).rejects.toMatchObject({ name: 'AbortError' });
    const expiry = expect(p.scheduleRead(run)).rejects.toMatchObject({ name: 'ReadQueueBusy' });
    await vi.advanceTimersByTimeAsync(100);
    await expiry;
    expect(run).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });
});
