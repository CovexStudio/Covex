import { afterEach, describe, expect, it, vi } from 'vitest';
import { p2shAddressOf, scriptHashOf } from '../claimModel.js';

const key = scriptHashOf('51');
// Older claim records need neither a covenant ID nor a network property.
const archived = {
  ok: true, key, covenant_id: null, latest_script_hash: key, latest_script_hex: '51',
  claim: { script_hash: key, redeem_hex: '51', address: p2shAddressOf(key), proof: 'key' },
  node_error: null, coins: [], balance_sompi: 0,
};
const missing = { ok: false, code: 'not_claimed', error: 'nobody has claimed this covenant on Covex' };

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe('claim reads through the supported API base', () => {
  it.each([
    ['', '/api'], ['/api/', '/api'], ['https://covex.studio/api/', 'https://covex.studio/api'],
    ['https://api.covex.studio/', 'https://api.covex.studio'],
  ])('preserves older claims and explicit not-claimed replies through %s', async (base, prefix) => {
    vi.stubEnv('VITE_API_BASE', base);
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(Response.json(archived))
      .mockResolvedValueOnce(Response.json(missing, { status: 404 }));
    vi.stubGlobal('fetch', fetchImpl);
    const { getClaim } = await import('../claimApi.js');
    expect(await getClaim(key)).toEqual(archived);
    expect(await getClaim(key)).toEqual({ ok: false, notFound: true, error: missing.error });
    expect(fetchImpl.mock.calls.map(([url]) => url)).toEqual(Array(2).fill(prefix + '/claims/' + key));
  });

  it.each([
    [404, '<html>Proxy could not find this path</html>'], [404, {}],
    [404, { ok: false, code: 'route_missing' }], [404, { ...missing, ok: true }],
    [404, { ...missing, claim: archived.claim }], [404, archived],
    [200, missing], [200, { ...archived, notFound: true }], [200, { ...archived, code: 'not_claimed' }],
    [200, { ok: true, key }], [200, { ...archived, claim: [] }],
  ])('refuses ambiguous HTTP %i with body %#', async (status, body) => {
    vi.stubGlobal('fetch', async () => typeof body === 'string'
      ? new Response(body, { status }) : Response.json(body, { status }));
    const { getClaim } = await import('../claimApi.js');
    await expect(getClaim(key)).rejects.toThrow();
  });
});
