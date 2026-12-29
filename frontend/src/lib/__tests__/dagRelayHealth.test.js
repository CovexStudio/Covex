import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import {
  isErrorHtml,
  isJsonPayload,
  isDagShellHtml,
  probeDagRelay,
  watchDagRelayHealth,
  guardDagFrameFetch,
} from '../dagRelayHealth.js';

describe('dag relay response checks', () => {
  it('rejects 504 and nginx-style HTML error pages', () => {
    expect(isErrorHtml(504, 'text/html', '<html>504 Gateway Time-out</html>')).toBe(true);
    expect(isErrorHtml(200, 'text/html', 'error code: 504')).toBe(true);
    expect(isErrorHtml(200, 'text/html', '<!doctype html><title>502</title>')).toBe(true);
    expect(isErrorHtml(200, 'text/html', '<div id="root"></div>')).toBe(false);
  });

  it('accepts JSON by content-type or by body, and rejects HTML posing as JSON', () => {
    expect(isJsonPayload(200, 'application/json', '{"kaspadVersion":"2.1.0"}')).toBe(true);
    expect(isJsonPayload(200, '', '{"ok":true}')).toBe(true);
    expect(isJsonPayload(200, 'text/html', '{"ok":true}')).toBe(false);
    expect(isJsonPayload(504, 'application/json', '{"error":"gw"}')).toBe(false);
    expect(isJsonPayload(200, 'application/json', '<html>504</html>')).toBe(false);
  });

  it('accepts a healthy DAG shell and rejects a 504 shell', () => {
    expect(isDagShellHtml(200, 'text/html', '<!doctype html><div id="root"></div>')).toBe(true);
    expect(isDagShellHtml(504, 'text/html', '<html>504 Gateway Time-out</html>')).toBe(false);
    expect(isDagShellHtml(200, 'application/json', '{}')).toBe(false);
  });
});

describe('probeDagRelay', () => {
  it('passes only when the shell is HTML 200 and the API body is JSON 200', async () => {
    const fetchImpl = vi.fn(async (url) => {
      if (String(url).includes('/dag-api/')) {
        return { ok: true, status: 200, headers: { get: () => '' }, text: async () => '{"kaspadVersion":"2.1.0"}' };
      }
      return { ok: true, status: 200, headers: { get: () => 'text/html' }, text: async () => '<!doctype html><div id="root"></div>' };
    });
    await expect(probeDagRelay({ fetchImpl })).resolves.toEqual({ ok: true });
    expect(fetchImpl).toHaveBeenCalled();
  });

  it('fails quietly when the API returns a 504 HTML page', async () => {
    const fetchImpl = vi.fn(async (url) => {
      if (String(url).includes('/dag-api/')) {
        return {
          ok: false,
          status: 504,
          headers: { get: () => 'text/html' },
          text: async () => '<html><center>504 Gateway Time-out</center></html>',
        };
      }
      return { ok: true, status: 200, headers: { get: () => 'text/html' }, text: async () => '<!doctype html><div id="root"></div>' };
    });
    const result = await probeDagRelay({ fetchImpl });
    expect(result.ok).toBe(false);
    expect(result.reason).toBe('api');
    expect(result.status).toBe(504);
  });

  it('fails when .json would throw on a 200 HTML body', async () => {
    const fetchImpl = vi.fn(async (url) => {
      if (String(url).includes('/dag-api/')) {
        return { ok: true, status: 200, headers: { get: () => 'text/html' }, text: async () => '<html>Cannot GET /appConfig</html>' };
      }
      return { ok: true, status: 200, headers: { get: () => 'text/html' }, text: async () => '<!doctype html><div id="root"></div>' };
    });
    const result = await probeDagRelay({ fetchImpl });
    expect(result.ok).toBe(false);
    expect(result.reason).toBe('api');
  });
});

describe('guardDagFrameFetch', () => {
  it('makes .json() resolve undefined on HTML or a failed parse, without throwing', async () => {
    const raw = vi.fn(async () => ({
      ok: false,
      status: 504,
      headers: { get: () => 'text/html' },
      json: async () => { throw new SyntaxError("Unexpected token '<'"); },
    }));
    const iframe = { contentWindow: { fetch: raw, addEventListener: vi.fn() } };
    expect(guardDagFrameFetch(iframe)).toBe(true);
    const res = await iframe.contentWindow.fetch('/dag-api/head?heightDifference=10');
    await expect(res.json()).resolves.toBeUndefined();
  });
});

describe('DAG health checks during navigation', () => {
  let host, stop;
  beforeEach(() => {
    host = new EventTarget();
    vi.useFakeTimers();
  });
  afterEach(() => {
    stop?.();
    stop = undefined;
    vi.useRealTimers();
  });
  const reply = path => path.startsWith('/dag-api/')
    ? new Response('{}', { headers: { 'content-type': 'application/json' } })
    : new Response('<!doctype html><title>Graph</title>', { headers: { 'content-type': 'text/html' } });

  it('does not start an already cancelled shell read', async () => {
    const controller = new AbortController();
    controller.abort();
    const fetchImpl = vi.fn(reply);
    await expect(probeDagRelay({ fetchImpl, signal: controller.signal })).resolves.toMatchObject({ ok: false });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('does not fetch configuration after an exiting document finishes decoding the shell', async () => {
    const controller = new AbortController();
    const body = Promise.withResolvers();
    const fetchImpl = vi.fn(async () => ({
      status: 200, ok: true, headers: { 'content-type': 'text/html' }, text: () => body.promise,
    }));
    const result = probeDagRelay({ fetchImpl, signal: controller.signal });
    await vi.advanceTimersByTimeAsync(0);
    controller.abort();
    body.resolve('<!doctype html><title>Graph</title>');
    await expect(result).resolves.toMatchObject({ ok: false });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(fetchImpl.mock.calls[0][1].signal.aborted).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(['beforeunload', 'pagehide'])('holds the initial check from %s through restoration', async event => {
    const fetchImpl = vi.fn(reply), healthy = vi.fn();
    stop = watchDagRelayHealth(signal => probeDagRelay({ signal, fetchImpl }), healthy, host);
    await vi.advanceTimersByTimeAsync(3999);
    host.dispatchEvent(new Event(event));
    host.dispatchEvent(new Event('keydown'));
    host.dispatchEvent(new Event('pointerdown'));
    await vi.advanceTimersByTimeAsync(60000);
    expect(fetchImpl).not.toHaveBeenCalled();
    host.dispatchEvent(new Event('pageshow'));
    host.dispatchEvent(new Event('pageshow'));
    await vi.advanceTimersByTimeAsync(4000);
    expect(fetchImpl.mock.calls.map(([url]) => url)).toEqual(['/dag/?theme=dark', '/dag-api/appConfig']);
    expect(healthy).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(['shell', 'configuration'])('cancels the in-flight %s without retrying on the old page', async stage => {
    const healthy = vi.fn();
    let pendingSignal;
    const fetchImpl = vi.fn((path, { signal }) => {
      if (stage === 'configuration' && path.startsWith('/dag/')) return reply(path);
      pendingSignal = signal;
      return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)));
    });
    stop = watchDagRelayHealth(signal => probeDagRelay({ signal, fetchImpl }), healthy, host);
    await vi.advanceTimersByTimeAsync(4000);
    expect(pendingSignal.aborted).toBe(false);
    host.dispatchEvent(new Event('beforeunload'));
    expect(pendingSignal.aborted).toBe(true);
    host.dispatchEvent(new Event('pagehide'));
    host.dispatchEvent(new Event('pointerdown'));
    await vi.advanceTimersByTimeAsync(60000);
    expect(fetchImpl).toHaveBeenCalledTimes(stage === 'shell' ? 1 : 2);
    expect(healthy).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('keeps the existing retry cadence and resumes once after staying on the page', async () => {
    const healthy = vi.fn();
    const probe = vi.fn(async () => ({ ok: false }));
    stop = watchDagRelayHealth(probe, healthy, host);
    await vi.advanceTimersByTimeAsync(11999);
    expect(probe).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(probe).toHaveBeenCalledTimes(2);
    // A dirty editor can prevent navigation after the observer sees the event.
    host.addEventListener('beforeunload', event => event.preventDefault());
    host.dispatchEvent(new Event('beforeunload', { cancelable: true }));
    await vi.advanceTimersByTimeAsync(60000);
    expect(probe).toHaveBeenCalledTimes(2);
    probe.mockResolvedValue({ ok: true });
    host.dispatchEvent(new Event('keydown'));
    host.dispatchEvent(new Event('pointerdown'));
    await vi.advanceTimersByTimeAsync(4000);
    expect(healthy).toHaveBeenCalledTimes(1);
    expect(probe).toHaveBeenCalledTimes(3);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('does not apply an obsolete result after unmount or resume a disposed reader', async () => {
    const reply = Promise.withResolvers();
    const probe = vi.fn(() => reply.promise), healthy = vi.fn();
    stop = watchDagRelayHealth(probe, healthy, host);
    await vi.advanceTimersByTimeAsync(4000);
    stop();
    expect(probe.mock.calls[0][0].aborted).toBe(true);
    reply.resolve({ ok: true });
    host.dispatchEvent(new Event('pageshow'));
    await vi.advanceTimersByTimeAsync(60000);
    expect(healthy).not.toHaveBeenCalled();
    expect(probe).toHaveBeenCalledTimes(1);
  });
});
