import { describe, it, expect, vi } from 'vitest';
import {
  isErrorHtml,
  isJsonPayload,
  isDagShellHtml,
  probeDagRelay,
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

describe('CC-114 DAG request guard', () => {
  it('replaces a heightDifference that is not a finite number and leaves real numbers alone', async () => {
    const { badHeightDifference, safeDagArgs } = await import('../dagRelayHealth.js');
    for (const v of ['NaN', 'undefined', 'null', 'Infinity', 'abc']) expect(badHeightDifference('/dag-api/head?heightDifference=' + v)).toBe(true);
    for (const v of ['9', '14', '0']) expect(badHeightDifference('/dag-api/head?heightDifference=' + v)).toBe(false);
    expect(badHeightDifference('/dag-api/appConfig')).toBe(false);
    const [fixed] = safeDagArgs(['/dag-api/head?heightDifference=NaN'], { innerWidth: 390 });
    expect(fixed).not.toMatch(/NaN/);
    expect(fixed).toMatch(/heightDifference=\d+$/);
    expect(safeDagArgs(['/dag-api/head?heightDifference=9'])[0]).toBe('/dag-api/head?heightDifference=9');
  });

  it('never sends NaN from the guarded frame and shares identical reads made close together', async () => {
    const raw = vi.fn(async () => ({
      ok: true, status: 200, headers: { get: () => 'application/json' },
      json: async () => ({ blocks: [] }), clone() { return { ...this }; },
    }));
    const iframe = { contentWindow: { fetch: raw, addEventListener: vi.fn(), innerWidth: 320 } };
    expect(guardDagFrameFetch(iframe)).toBe(true);
    await iframe.contentWindow.fetch('/dag-api/head?heightDifference=NaN');
    expect(raw).toHaveBeenCalledTimes(1);
    expect(String(raw.mock.calls[0][0])).not.toMatch(/NaN/);
    await Promise.all([iframe.contentWindow.fetch('/dag-api/head?heightDifference=9'), iframe.contentWindow.fetch('/dag-api/head?heightDifference=9')]);
    expect(raw).toHaveBeenCalledTimes(2);
  });
});
