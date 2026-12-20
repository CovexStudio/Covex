import { blake2b } from '@noble/hashes/blake2b';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { encodeKaspaAddress } from '../multiparty/kaspaAddress.js';
import { liveLockRecord, pageLockChange, publishLiveLock, recordLiveRaffleCoin } from '../covenantReuse.js';

const page = '31'.repeat(32);
const tx = '13'.repeat(32);
const creator = '03'.repeat(32);
const lock = liveLockRecord({
  txId: tx, redeemHex: '51', redeemKind: 'raffle_ten',
  address: encodeKaspaAddress(blake2b(Uint8Array.of(81), { dkLen: 32 }), { version: 8 }),
  kit: { creator, commitment: '04'.repeat(32), slots: [{ owner: creator, secretHash: '12'.repeat(32) }, null] },
});
const ok = value => ({ ok: true, json: async () => value });
function mockPage({ receipt, current, challenge, sign } = {}) {
  const submitted = [];
  const controller = new AbortController();
  const signMessage = vi.fn(sign || (async () => 'approved'));
  const fetchImpl = vi.fn(async (url, opts) => {
    const { pathname, searchParams } = new URL(url, 'https://test.invalid');
    if (pathname.includes('terminal-config-challenge')) {
      const expected = 'covex-config-v2:' + page + ':76:' + searchParams.get('digest') + ':once';
      return challenge ? challenge(expected) : ok({ nonce: 'once', message: expected, version: 2 });
    }
    if (opts.method === 'GET') return ok(current || { success: true, config: { theme: { heading: 'Hello' } }, revision: 76 });
    const data = JSON.parse(opts.body);
    submitted.push(data);
    return ok({ success: true, revision: 77, content_digest: data.content_digest, ...receipt });
  });
  const start = overrides => publishLiveLock({
    covenantId: page, address: creator, liveLock: lock, signMessage, fetchImpl,
    signal: controller.signal, toUrl: path => path, ...overrides,
  });
  return { start, signMessage, submitted, fetchImpl, controller };
}

afterEach(() => vi.useRealTimers());
describe('Public ticket registration', () => {
  it('only transmits the public script and transaction reference', async () => {
    const fetchImpl = vi.fn(async () => ok({ ok: true, covenant_id: tx }));
    await recordLiveRaffleCoin({ liveLock: lock, fetchImpl });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(JSON.parse(fetchImpl.mock.calls[0][1].body)).toEqual({ covenant_id: tx, redeem_script_hex: '51' });
  });
  it.each([{ ok: true }, { ok: true, covenant_id: page }, { ok: false, covenant_id: tx }])(
    'reports an incomplete or mismatched index receipt', async result => {
      await expect(recordLiveRaffleCoin({ liveLock: lock, fetchImpl: async () => ok(result) })).rejects.toThrow(/ticket/);
    },
  );
});
describe('Separate public page approval', () => {
  it.each([
    { tx_id: '' }, { address: 'unknown' }, { redeem_script_hex: '52' }, { reveal: 'omit' },
    { kit: { ...lock.kit, private: 'omit' } }, { kit: { ...lock.kit, slots: [{ ...lock.kit.slots[0], preimage: 'omit' }] } },
  ])('refuses mismatched and private fields before opening a wallet', async bad => {
    const changed = { ...lock, ...bad };
    const prepareWalletWindow = vi.fn(() => true);
    expect(pageLockChange(page, creator, changed)).toBeNull();
    const flow = mockPage();
    await expect(flow.start({ liveLock: changed, prepareWalletWindow })).rejects.toThrow(/public fields/);
    expect(prepareWalletWindow).not.toHaveBeenCalled();
    expect(flow.fetchImpl).not.toHaveBeenCalled();
    expect(flow.signMessage).not.toHaveBeenCalled();
  });
  it('sends one approved copy tied to the exact content and revision', async () => {
    const proposal = structuredClone(lock);
    const flow = mockPage();
    const completion = flow.start({ liveLock: proposal });
    proposal.kit.slots[0].owner = tx;
    expect((await completion).revision).toBe(77);
    expect(flow.signMessage).toHaveBeenCalledTimes(1);
    expect(flow.submitted).toHaveLength(1);
    const [post] = flow.submitted;
    expect(post.theme).toEqual({ heading: 'Hello', live_lock: lock, raffle_kit: lock.kit });
    expect(post.expected_revision).toBe(76);
    expect(flow.signMessage.mock.calls[0][0]).toBe('covex-config-v2:' + page + ':76:' + post.content_digest + ':once');
  });
  it.each([{ revision: 76 }, { revision: 78 }, { content_digest: '' }, { content_digest: tx }])(
    'treats a wrong receipt as unknown and never requests another approval', async receipt => {
      const flow = mockPage({ receipt });
      await expect(flow.start()).rejects.toThrow(/published version/);
      expect(flow.submitted).toHaveLength(1);
      expect(flow.signMessage).toHaveBeenCalledTimes(1);
    },
  );
  it('refuses a stale revision in the challenge', async () => {
    const flow = mockPage({ challenge: message => ok({ nonce: 'once', message: message.replace(':76:', ':75:') }) });
    await expect(flow.start()).rejects.toThrow(/Nothing was signed/);
    expect(flow.signMessage).not.toHaveBeenCalled();
    expect(flow.submitted).toHaveLength(0);
  });
  it.each(['challenge', 'approval'])('drops a delayed %s after the account changes', async stage => {
    const pending = Promise.withResolvers();
    const ready = Promise.withResolvers();
    const hold = answer => {
      ready.resolve();
      return pending.promise.then(() => answer);
    };
    const flow = mockPage(stage === 'approval' ? { sign: () => hold('approved') }
      : { challenge: message => hold(ok({ nonce: 'once', message })) });
    const request = flow.start();
    await ready.promise;
    flow.controller.abort();
    await expect(request).rejects.toMatchObject({ name: 'AbortError' });
    pending.resolve();
    await new Promise(resolve => setTimeout(resolve, 5));
    expect(flow.submitted).toHaveLength(0);
    expect(flow.signMessage).toHaveBeenCalledTimes(stage === 'approval' ? 1 : 0);
  });
  it('bounds unresponsive wallet approval and discards a late response', async () => {
    vi.useFakeTimers();
    const held = Promise.withResolvers();
    const called = Promise.withResolvers();
    const flow = mockPage({ sign: () => { called.resolve(); return held.promise; } });
    const expired = expect(flow.start()).rejects.toThrow(/expired/);
    await called.promise;
    await vi.advanceTimersByTimeAsync(180_001);
    await expired;
    expect(flow.signMessage.mock.calls[0][2].aborted).toBe(true);
    held.resolve('approved');
    await vi.runAllTimersAsync();
    expect(flow.submitted).toHaveLength(0);
    expect(vi.getTimerCount()).toBe(0);
  });
});
