import { describe, it, expect, vi, afterEach } from 'vitest';
import { currentCoin } from '../ideChain.js';

const EVENT = 'ab'.repeat(32);
const COV = 'cd'.repeat(32);
const reply = (status, body) => Promise.resolve({ ok: status < 400, status, json: () => Promise.resolve(body) });

afterEach(() => vi.unstubAllGlobals());

describe('IDE opened from an event id', () => {
  it('resolves the event id to its root covenant coin', async () => {
    vi.stubGlobal('fetch', vi.fn((url) => {
      const u = String(url);
      if (u.includes(`/covenant-coin/${EVENT}`)) return reply(404, { error: 'not found' });
      if (u.includes(`/platform/projects/${EVENT}/instances`)) return reply(200, { instances: [{ covenant_id: 'ee'.repeat(32), parent_covenant_id: COV }, { covenant_id: COV, parent_covenant_id: null }] });
      if (u.includes(`/covenant-coin/${COV}`)) return reply(200, { current_coin: { txid: 't', index: 0 } });
      return reply(500, {});
    }));
    expect(await currentCoin(EVENT)).toEqual({ txid: 't', index: 0 });
  });
  it('gives null for an unknown id and never throws', async () => {
    vi.stubGlobal('fetch', vi.fn(() => reply(404, {})));
    expect(await currentCoin(EVENT)).toBe(null);
    expect(await currentCoin('nothex')).toBe(null);
  });
});
