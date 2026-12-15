import { describe, expect, it, vi } from 'vitest';
import { advanceClaim, advanceClaimWithRetry } from '../claimApi.js';

const noWait = { sleep: async () => {}, waitMs: 0 };

describe('advanceClaim', () => {
  it('sends script_hex next to the address', async () => {
    const f = vi.fn(async () => ({ json: async () => ({ ok: true }), status: 200, ok: true }));
    vi.stubGlobal('fetch', f);
    await advanceClaim('ab'.repeat(32), { address: 'kaspa:pq', scriptHex: '5152' });
    const body = JSON.parse(f.mock.calls[0][1].body);
    expect(body).toEqual({ address: 'kaspa:pq', script_hex: '5152' });
    vi.unstubAllGlobals();
  });
});

describe('advanceClaimWithRetry', () => {
  it('tries again while the network has not shown the coin, then stops on success', async () => {
    const call = vi.fn()
      .mockResolvedValueOnce({ ok: false, code: 'not_live_here' })
      .mockResolvedValueOnce({ ok: false, code: 'not_live_here' })
      .mockResolvedValueOnce({ ok: true, latest_script_hex: '5152' });
    const r = await advanceClaimWithRetry('c', {}, { ...noWait, call });
    expect(r.ok).toBe(true);
    expect(call).toHaveBeenCalledTimes(3);
  });
  it('stops at once on a script that does not match', async () => {
    const call = vi.fn().mockResolvedValue({ ok: false, code: 'bad_script_hex' });
    const r = await advanceClaimWithRetry('c', {}, { ...noWait, call });
    expect(r.code).toBe('bad_script_hex');
    expect(call).toHaveBeenCalledTimes(1);
  });
  it('gives up after the last try', async () => {
    const call = vi.fn().mockResolvedValue({ ok: false, code: 'not_live_here' });
    await advanceClaimWithRetry('c', {}, { ...noWait, call, tries: 4 });
    expect(call).toHaveBeenCalledTimes(4);
  });
});
