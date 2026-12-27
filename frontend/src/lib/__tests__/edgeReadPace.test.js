import { describe, expect, it, vi } from 'vitest';
import { createEdgeReadPacer, EDGE_READ_BURST, EDGE_READ_RATE } from '../edgeReadPace.js';

describe('edge read pace', () => {
  it('stays under the nginx burst, then refills slower than 10 a second', async () => {
    expect(EDGE_READ_BURST).toBeLessThanOrEqual(8);
    expect(EDGE_READ_RATE).toBeLessThanOrEqual(6);
    const started = [];
    let clock = 0;
    const scheduled = [];
    const pacer = createEdgeReadPacer({
      now: () => clock,
      schedule(fn, ms) {
        const item = { fn, at: clock + ms, cancelled: false };
        scheduled.push(item);
        return item;
      },
      clear(item) { if (item) item.cancelled = true; },
    });
    const jobs = Array.from({ length: 20 }, (_, i) => pacer.scheduleRead(async () => {
      started.push(i);
      return i;
    }));
    await Promise.resolve();
    expect(started).toHaveLength(EDGE_READ_BURST);
    clock += 1000;
    const due = scheduled.filter((item) => !item.cancelled && item.at <= clock);
    for (const item of due) item.cancelled = true;
    for (const item of due) item.fn();
    await Promise.resolve();
    expect(started.length).toBeGreaterThan(EDGE_READ_BURST);
    expect(started.length).toBeLessThanOrEqual(EDGE_READ_BURST + EDGE_READ_RATE);
    await Promise.all(jobs.slice(0, started.length));
  });

  it('retries an edge 503 and then returns the successful read', async () => {
    vi.useFakeTimers();
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce({ status: 503 })
      .mockResolvedValueOnce({ status: 200 });
    const pacer = createEdgeReadPacer({ fetchImpl });
    const pending = pacer.pacedFetch('/api/status');
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(500);
    await expect(pending).resolves.toMatchObject({ status: 200 });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    vi.useRealTimers();
  });

  it('retries a 502 and a 504 the same way as an edge 503', async () => {
    vi.useFakeTimers();
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce({ status: 502 })
      .mockResolvedValueOnce({ status: 504 })
      .mockResolvedValueOnce({ status: 200 });
    const pacer = createEdgeReadPacer({ fetchImpl });
    const pending = pacer.pacedFetch('/status');
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(500);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(900);
    await expect(pending).resolves.toMatchObject({ status: 200 });
    expect(fetchImpl).toHaveBeenCalledTimes(3);
    vi.useRealTimers();
  });

  it('retries a client timeout, then returns the successful read', async () => {
    vi.useFakeTimers();
    let n = 0;
    const fetchImpl = vi.fn().mockImplementation((_url, init) => new Promise((resolve, reject) => {
      n += 1;
      if (n === 1) {
        init.signal.addEventListener('abort', () => {
          const err = new Error('The read was cancelled.');
          err.name = 'AbortError';
          reject(err);
        });
        return;
      }
      resolve({ status: 200 });
    }));
    const pacer = createEdgeReadPacer({ fetchImpl });
    const pending = pacer.pacedFetch('/status', {}, { timeoutMs: 100 });
    await vi.advanceTimersByTimeAsync(100);
    await vi.advanceTimersByTimeAsync(500);
    await expect(pending).resolves.toMatchObject({ status: 200 });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    vi.useRealTimers();
  });

  it('a list read jumps ahead of catalogue reads already waiting', async () => {
    const order = [];
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    let clock = 0;
    const scheduled = [];
    const pacer = createEdgeReadPacer({
      now: () => clock,
      schedule(fn, ms) {
        const item = { fn, at: clock + ms, cancelled: false };
        scheduled.push(item);
        return item;
      },
      clear(item) { if (item) item.cancelled = true; },
    });
    const blockers = Array.from({ length: EDGE_READ_BURST }, () => pacer.scheduleRead(() => gate));
    await Promise.resolve();
    const catalogue = pacer.scheduleRead(async () => { order.push('catalogue'); });
    const list = pacer.scheduleRead(async () => { order.push('list'); }, { priority: 0 });
    release();
    await Promise.resolve();
    clock += 1000;
    const due = scheduled.filter((item) => !item.cancelled && item.at <= clock);
    for (const item of due) item.cancelled = true;
    for (const item of due) item.fn();
    await Promise.all([...blockers, catalogue, list]);
    expect(order[0]).toBe('list');
  });
});

describe('public reads during a second navigation', () => {
  it.each(['/status','/events/templates','/explore/events','/covenants?state=funded'])('stops %s before the browser cancels it', async path => {
    const host = new EventTarget();
    vi.stubGlobal('window',host);
    const remove = vi.spyOn(host,'removeEventListener');
    const started = Promise.withResolvers();
    const fetchImpl = vi.fn((_url,{signal}) => new Promise((_resolve,reject) => {
      started.resolve(signal);
      signal.addEventListener('abort', () => reject(new Error('interrupted')));
    }));
    try {
      const read = createEdgeReadPacer({fetchImpl}).pacedFetch('/api'+path);
      const signal = await started.promise;
      host.dispatchEvent(new Event('beforeunload'));
      await expect(read).rejects.toMatchObject({name:'AbortError'});
      expect(signal.aborted).toBe(true);
      expect(fetchImpl).toHaveBeenCalledTimes(1);
      expect(remove).toHaveBeenCalledWith('beforeunload',expect.any(Function));
    } finally { vi.unstubAllGlobals(); }
  });

  it.each([['kaspa%3Aexample',false],['kaspa:example',true]])('ends the active balance read for %s on document leave', async (address, shared) => {
    const host = new EventTarget();
    vi.stubGlobal('window',host);
    const started = Promise.withResolvers();
    const fetchImpl = vi.fn((_url,{signal}) => new Promise((_resolve,reject) => {
      started.resolve(signal);
      signal.addEventListener('abort', () => reject(new DOMException('Aborted','AbortError')));
    }));
    const caller = new AbortController();
    try {
      const {pacedFetch} = createEdgeReadPacer({fetchImpl});
      const init = shared ? {signal:caller.signal} :
        {signal:caller.signal, credentials:'omit', cache:'no-store', redirect:'error', referrerPolicy:'no-referrer'};
      const path='/api/address/'+address+'/balance?network=mainnet';
      const reads = Array.from({length:shared?2:1},()=>pacedFetch(path,init));
      const outcomes = Promise.allSettled(reads);
      const signal = await started.promise;
      host.dispatchEvent(new Event('beforeunload'));
      expect(signal.aborted).toBe(true);
      expect(caller.signal.aborted).toBe(false);
      for (const result of await outcomes) expect(result).toMatchObject({status:'rejected',reason:{name:'AbortError'}});
      expect(fetchImpl).toHaveBeenCalledTimes(1);
    } finally { caller.abort(); vi.unstubAllGlobals(); }
  });

  it('detaches after success and never binds writes or other endpoints', async () => {
    const host = new EventTarget();
    vi.stubGlobal('window',host);
    const add = vi.spyOn(host,'addEventListener');
    const remove = vi.spyOn(host,'removeEventListener');
    const fetchImpl = vi.fn(async () => new Response('{}'));
    try {
      const {pacedFetch} = createEdgeReadPacer({fetchImpl});
      await pacedFetch('/api/status');
      expect(remove).toHaveBeenCalledWith('beforeunload',add.mock.calls[0][1]);
      await pacedFetch('/api/covenants', {method:'POST'});
      await pacedFetch('/api/submit?next=/status');
      await pacedFetch('/api/address/x/balance', {method:'POST'});
      await pacedFetch('/api/submit?next=/address/x/balance');
      expect(add).toHaveBeenCalledTimes(1);
      host.dispatchEvent(new Event('beforeunload'));
      for (const [,init] of fetchImpl.mock.calls) expect(init.signal.aborted).toBe(false);
    } finally { vi.unstubAllGlobals(); }
  });
});

it.each(['/api/platform/pending?signer=fixture&limit=4', '/api/platform/pending/'+'a'.repeat(64), '/api/events?network=mainnet'])(
  'ends in-flight account reads on document unload at %s', async path => {
    const host = new EventTarget();
    vi.stubGlobal('window',host);
    try {
      let started;
      const ready = new Promise(resolve=>{started=resolve;});
      const {pacedFetch}=createEdgeReadPacer({fetchImpl:(_,init)=>new Promise((resolve,reject)=>{
        started(init.signal);
        init.signal.addEventListener('abort',()=>reject(new DOMException('Aborted','AbortError')));
      })});
      const controller = new AbortController();
      const request = pacedFetch(path,{signal:controller.signal});
      const pending = expect(request).rejects.toHaveProperty('name','AbortError');
      const signal = await ready;
      host.dispatchEvent(new Event('beforeunload'));
      const cancelled = signal.aborted;
      controller.abort();
      await pending;
      expect(cancelled).toBe(true);
    } finally {vi.unstubAllGlobals();}
  });
