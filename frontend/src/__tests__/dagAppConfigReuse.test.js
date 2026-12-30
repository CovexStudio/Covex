import { describe, it, expect, beforeEach } from 'vitest';
import { probeDagRelay, guardDagFrameFetch, recentDagAppConfig, forgetDagAppConfig, DAG_APP_CONFIG_REUSE_MS } from '../lib/dagRelayHealth.js';

const jsonRes = (body) => new Response(body, { status: 200, headers: { 'content-type': 'application/json' } });
const htmlRes = (body) => new Response(body, { status: 200, headers: { 'content-type': 'text/html' } });

function frameWith(fetchImpl) {
  const iframe = { contentWindow: { fetch: fetchImpl, addEventListener() {} } };
  guardDagFrameFetch(iframe);
  return iframe.contentWindow;
}

describe('appConfig reuse for the DAG health check', () => {
  beforeEach(() => forgetDagAppConfig());
  it('uses the appConfig the DAG frame already read instead of asking again', async () => {
    const w = frameWith(async () => jsonRes('{"network":"mainnet"}'));
    await (await w.fetch('/dag-api/appConfig')).text();
    await new Promise((r) => setTimeout(r, 0));
    expect(recentDagAppConfig()).toMatchObject({ status: 200 });
    const calls = [];
    const real = globalThis.fetch;
    globalThis.fetch = async (u) => { calls.push(String(u)); return String(u).includes('appConfig') ? jsonRes('{}') : htmlRes('<!doctype html><html><body>dag</body></html>'); };
    try {
      const res = await probeDagRelay({});
      expect(res).toEqual({ ok: true });
    } finally { globalThis.fetch = real; }
    expect(calls).toEqual(['/dag/?theme=dark']);
  });
  it('does not remember a failed appConfig read', async () => {
    const w = frameWith(async () => new Response('bad', { status: 502, headers: { 'content-type': 'text/html' } }));
    await w.fetch('/dag-api/appConfig').catch(() => {});
    await new Promise((r) => setTimeout(r, 0));
    expect(recentDagAppConfig()).toBeNull();
  });
  it('forgets an old appConfig read', async () => {
    const w = frameWith(async () => jsonRes('{}'));
    await (await w.fetch('https://covex.studio/dag-api/appConfig')).text();
    await new Promise((r) => setTimeout(r, 0));
    expect(recentDagAppConfig('/dag-api/appConfig', Date.now() + DAG_APP_CONFIG_REUSE_MS + 1)).toBeNull();
  });
});
