import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { watchObservedRead } from './observedRead.js';

describe('scoped chain observations', () => {
  let page, host, reports, read, stop, calls;
  beforeEach(() => {
    vi.useFakeTimers();
    page = new EventTarget();
    host = new EventTarget();
    reports = [];
    calls = [];
    read = signal => new Promise((resolve, reject) => calls.push({ resolve, reject, signal }));
    stop = watchObservedRead(read, result => reports.push(result), { interval: 300, timeout: 500, page, host });
  });
  afterEach(() => {
    stop();
    expect(vi.getTimerCount()).toBe(0);
    vi.useRealTimers();
  });
  const flush = async (ms = 0) => vi.advanceTimersByTimeAsync(ms);
  it('never overlaps one observation and leaves no timer after cancellation', async () => {
    await flush();
    host.dispatchEvent(new Event('online'));
    host.dispatchEvent(new Event('pageshow'));
    await flush(499);
    expect(calls).toHaveLength(1);
    stop();
    expect(calls[0].signal.aborted).toBe(true);
    calls[0].resolve('late');
    host.dispatchEvent(new Event('pageshow'));
    await flush(2000);
    expect(reports).toEqual([]);
  });
  it('expires well-formed data on timeout and drops its late reply', async () => {
    await flush();
    calls[0].resolve(120);
    await flush(799);
    expect(reports.at(-1)).toEqual({status:'ok',value:120});
    expect(calls).toHaveLength(2);
    await flush(1);
    expect(calls[1].signal.aborted).toBe(true);
    expect(reports.at(-1)).toEqual({status:'unavailable'});
    calls[1].resolve(140);
    await flush(300);
    expect(reports.at(-1)).toEqual({status:'unavailable'});
    calls[2].resolve(160);
    await flush();
    expect(reports.at(-1)).toEqual({status:'ok',value:160});
  });
  it('stops polling when hidden, recovers on return, and clears stale data offline', async () => {
    await flush();
    page.hidden = true;
    page.dispatchEvent(new Event('visibilitychange'));
    await flush(30000);
    expect(calls[0].signal.aborted).toBe(true);
    expect(calls).toHaveLength(1);
    page.hidden = false;
    page.dispatchEvent(new Event('visibilitychange'));
    host.dispatchEvent(new Event('pageshow'));
    await flush();
    expect(calls).toHaveLength(2);
    calls[1].resolve('good');
    await flush();
    host.dispatchEvent(new Event('offline'));
    expect(reports.at(-1)).toEqual({status:'unavailable'});
    await flush(1000);
    expect(calls).toHaveLength(2);
    host.dispatchEvent(new Event('online'));
    await flush();
    calls[2].reject(new Error('node offline'));
    await flush();
    expect(reports.at(-1)).toEqual({status:'unavailable'});
  });
});
