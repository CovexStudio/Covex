// covexbot 2026-11-23 v4 (owner t32u): the wallet menu was stuck on "Disconnecting..."
// because the site waited for a hosted wallet reply that a phone never delivered.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { revokeWithin } from '../walletProviderCore.js';

afterEach(() => { vi.useRealTimers(); });

describe('revokeWithin never holds the disconnect', () => {
  it('resolves after the limit when the hosted wallet never answers', async () => {
    vi.useFakeTimers();
    const silent = { isCovexHosted: true, disconnect: vi.fn(() => new Promise(() => {})) };
    const out = revokeWithin(silent, 4000, { needsAck: true });
    await vi.advanceTimersByTimeAsync(4001);
    await expect(out).resolves.toEqual({ ok: false, timedOut: true });
    expect(silent.disconnect).toHaveBeenCalledTimes(1);
  });

  it('reports ok when Covex Wallet confirms the revoke', async () => {
    const p = { isCovex: true, disconnect: vi.fn(async () => ({ revoked: true })) };
    await expect(revokeWithin(p, 4000, { needsAck: true })).resolves.toEqual({ ok: true });
  });

  it('a refused or thrown revoke resolves instead of rejecting', async () => {
    const refused = { isCovexHosted: true, disconnect: vi.fn(async () => ({ revoked: false })) };
    const thrown = { isCovex: true, disconnect: vi.fn(async () => { throw new Error('x'); }) };
    await expect(revokeWithin(refused, 4000, { needsAck: true })).resolves.toEqual({ ok: false });
    await expect(revokeWithin(thrown, 4000, { needsAck: true })).resolves.toEqual({ ok: false });
  });

  it('a missing provider still resolves at once', async () => {
    await expect(revokeWithin(null, 4000, { needsAck: true })).resolves.toEqual({ ok: false, missing: true });
    await expect(revokeWithin(null, 4000)).resolves.toEqual({ ok: true, missing: true });
  });

  it('third-party wallets are best effort', async () => {
    const ext = { disconnect: vi.fn(async () => undefined) };
    await expect(revokeWithin(ext, 4000)).resolves.toEqual({ ok: true });
  });
});
