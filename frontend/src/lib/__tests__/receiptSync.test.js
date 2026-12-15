import { describe, expect, it, vi } from 'vitest';
import { postUntilOnChain, syncSavedReceipts, unlistedReceipts } from '../receiptSync.js';

const rec = (id) => ({ tx_id: id.repeat(64), index: 1, value_sompi: 50000000, redeem_hex: 'aa' });

describe('postUntilOnChain', () => {
  it('retries the 409 not unspent answer until the server takes the receipt', async () => {
    const post = vi.fn()
      .mockResolvedValueOnce({ ok: false, status: 409, body: { error: 'That receipt coin is not unspent on chain.', success: false } })
      .mockResolvedValueOnce({ ok: false, status: 409, body: { success: false } })
      .mockResolvedValueOnce({ ok: true, status: 200, body: { success: true } });
    const out = await postUntilOnChain('/x', {}, { post, wait: async () => {} });
    expect(out.ok).toBe(true);
    expect(post).toHaveBeenCalledTimes(3);
  });
  it('stops on a hard refusal', async () => {
    const post = vi.fn().mockResolvedValue({ ok: false, status: 400, body: { error: 'That receipt does not match this event instance.' } });
    await postUntilOnChain('/x', {}, { post, wait: async () => {} });
    expect(post).toHaveBeenCalledTimes(1);
  });
  it('gives up after the set tries', async () => {
    const post = vi.fn().mockResolvedValue({ ok: false, status: 409, body: {} });
    await postUntilOnChain('/x', {}, { post, wait: async () => {}, tries: 4 });
    expect(post).toHaveBeenCalledTimes(4);
  });
});

describe('syncSavedReceipts', () => {
  it('sends only receipts the server row does not list', async () => {
    const row = { covenant_id: 'c'.repeat(64), receipts: [rec('a')] };
    expect(unlistedReceipts(row, [rec('a'), rec('b')]).map((r) => r.tx_id[0])).toEqual(['b']);
    const post = vi.fn().mockResolvedValue({ ok: true, status: 200, body: { success: true } });
    const took = await syncSavedReceipts('guess_pips', row, { post, saved: [rec('a'), rec('b')] });
    expect(took).toBe(1);
    expect(post).toHaveBeenCalledWith(`/events/templates/guess_pips/instances/${'c'.repeat(64)}/receipts`, { tx_id: 'b'.repeat(64), index: 1, value_sompi: 50000000, redeem_hex: 'aa' });
  });
});
