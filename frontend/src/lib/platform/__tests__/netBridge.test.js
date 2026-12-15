import { describe, it, expect } from 'vitest';
import { netPathProblem, netHandlers, NET_MAX_BYTES } from '../netBridge.js';
import { parseRequest } from '../bridge.js';

describe('net.get for creator sites', () => {
  it('the bridge knows net.get and wants a path', () => {
    expect(parseRequest({ cvx: 1, id: 'a', method: 'net.get', params: { path: '/status' } }).ok).toBe(true);
    expect(parseRequest({ cvx: 1, id: 'b', method: 'net.get', params: {} }).ok).toBe(false);
    expect(parseRequest({ cvx: 1, id: 'c', method: 'net.get', params: { path: 5 } }).ok).toBe(false);
  });
  it('allows public read areas and refuses everything else', () => {
    for (const p of ['/status', '/covenants?limit=5', '/address/kaspa:qq/utxos', '/platform/projects', '/covenant-coin/abc/children']) expect(netPathProblem(p)).toBe('');
    for (const p of ['status', '/admin/users', '/console/x', '/payment/credit', '/platform/uploads/x/chunk', '/platform/projects/k/cover', '/../etc', '//evil.com', '/status#x', '/covenants/ a', '/status\\x']) expect(netPathProblem(p)).not.toBe('');
  });
  it('makes a credential free GET on the API and returns json', async () => {
    let seen;
    const h = netHandlers({ apiUrl: (p) => `https://x.test/api${p}`, fetchImpl: async (u, o) => { seen = [u, o]; return { status: 200, ok: true, text: async () => '{"a":1}' }; } });
    expect(await h['net.get']({ path: '/status' })).toEqual({ status: 200, ok: true, json: { a: 1 }, text: '' });
    expect(seen[0]).toBe('https://x.test/api/status');
    expect(seen[1]).toMatchObject({ method: 'GET', credentials: 'omit', redirect: 'error' });
  });
  it('returns plain text and refuses a huge answer', async () => {
    const h = netHandlers({ apiUrl: (p) => p, fetchImpl: async () => ({ status: 200, ok: true, text: async () => 'hello' }) });
    expect(await h['net.get']({ path: '/status' })).toMatchObject({ json: null, text: 'hello' });
    const big = netHandlers({ apiUrl: (p) => p, fetchImpl: async () => ({ status: 200, ok: true, text: async () => 'x'.repeat(NET_MAX_BYTES + 1) }) });
    await expect(big['net.get']({ path: '/status' })).rejects.toThrow('larger than 2 MB');
  });
  it('refuses a bad path before any request', async () => {
    let called = 0;
    const h = netHandlers({ apiUrl: (p) => p, fetchImpl: async () => { called += 1; return {}; } });
    await expect(h['net.get']({ path: '/admin/x' })).rejects.toThrow('not readable');
    expect(called).toBe(0);
  });
});
