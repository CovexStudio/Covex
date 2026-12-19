import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { connectOnce } from './walletConnectAttempt.js';
import { connectProviderForUser, connectTimeoutForProvider, selectProviderNetwork } from './walletProviderCore.js';

function delayed() {
  let reply;
  const promise = new Promise(resolve => { reply = resolve; });
  return { promise, reply };
}

describe('App wallet connection lifecycle', () => {
  let host;
  beforeEach(() => {
    vi.useFakeTimers();
    host = Object.assign(new EventTarget(), { document: new EventTarget() });
    vi.stubGlobal('window', host);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('disconnect during silent discovery cannot open a new approval popup', async () => {
    const probe = delayed();
    const provider = { getAccounts: () => probe.promise, requestAccounts: vi.fn(async () => ['fixture']) };
    const stop = new AbortController();
    const pending = connectProviderForUser(provider, 'Wallet', { signal: stop.signal });
    stop.abort();
    probe.reply([]);
    expect(await pending).toMatchObject({ success: false, cancelled: true });
    expect(provider.requestAccounts).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('does not attach a hosted account returned after suspension past the deadline', async () => {
    const request = delayed();
    const provider = { isCovexHosted: true, requestAccounts: () => request.promise };
    const pending = connectProviderForUser(provider, 'Wallet');
    vi.setSystemTime(Date.now() + connectTimeoutForProvider(provider) + 1);
    host.dispatchEvent(new Event('pageshow'));
    request.reply(['fixture']);
    expect(await pending).toMatchObject({ success: false, error: expect.stringMatching(/timed out|respond|expired/i) });
    expect(vi.getTimerCount()).toBe(0);
  });
  it('never retries a provider refusal as an interactive request', async () => {
    const provider = {
      getAccounts: async () => { throw { code: 4001 }; },
      requestAccounts: vi.fn(),
    };
    expect(await connectProviderForUser(provider, 'Wallet')).toMatchObject({ success: false, cancelled: true });
    expect(provider.requestAccounts).not.toHaveBeenCalled();
  });

  it('an abandoned discovery cannot prompt after an extended suspension', async () => {
    const probe = delayed();
    const provider = { getAccounts: () => probe.promise, requestAccounts: vi.fn() };
    const pending = connectProviderForUser(provider, 'Wallet');
    vi.setSystemTime(Date.now() + connectTimeoutForProvider(provider) + 1);
    probe.reply([]);
    expect(await pending).toMatchObject({ success: false, error: expect.stringMatching(/expired/) });
    expect(provider.requestAccounts).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('refuses a second click without reusing the first successful result', async () => {
    const active = { current: null };
    const request = delayed();
    const pending = vi.fn();
    const work = vi.fn(() => request.promise);
    const first = connectOnce(active, work, { pending });
    expect(await connectOnce(active, work, { pending })).toMatchObject({ success: false, busy: true });
    expect(work).toHaveBeenCalledOnce();
    request.reply({ success: true });
    expect(await first).toEqual({ success: true });
    expect(active.current).toBeNull();
    expect(pending.mock.calls).toEqual([[true], [false]]);
  });

  it('an expired consent dialog cannot open a wallet from a later gesture', async () => {
    const active = { current: null };
    const gate = delayed();
    const report = vi.fn();
    let live;
    const pending = connectOnce(active, async ({ acknowledge }) =>
      acknowledge(check => { live = check; return gate.promise; }), { report });
    expect(live()).toBe(true);
    vi.setSystemTime(Date.now() + 181_000);
    expect(live()).toBe(false); // The click can precede pageshow.
    host.dispatchEvent(new Event('focus'));
    expect(await pending).toMatchObject({ success: false, cancelled: true });
    expect(active.current).toBeNull();
    expect(report).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
    expect(await connectOnce(active, ({ acknowledge }) => acknowledge(check => check()))).toBe(true);
    gate.reply(true);
    expect(live()).toBe(false);
  });

  it('disconnect releases the request immediately and late responses cannot clear retry state', async () => {
    const active = { current: null };
    const old = delayed();
    const fresh = delayed();
    const pending = vi.fn();
    const provider = { isCovexHosted: true, requestAccounts: vi.fn()
      .mockReturnValueOnce(old.promise).mockReturnValueOnce(fresh.promise) };
    const run = () => connectOnce(active,
      ({ signal }) => connectProviderForUser(provider, 'Wallet', { signal }), { pending });
    const first = run();
    active.current.abort();
    const second = run();
    old.reply(['earlier']);
    expect(await first).toMatchObject({ success: false, stale: true });
    expect(active.current).not.toBeNull();
    expect(pending).not.toHaveBeenCalledWith(false);
    fresh.reply(['current']);
    expect(await second).toEqual({ success: true, address: 'current' });
    expect(pending).toHaveBeenLastCalledWith(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('settles an unanswered approval on visibility restoration without a provider reply', async () => {
    const provider = { isCovexHosted: true, requestAccounts: () => delayed().promise };
    const pending = connectProviderForUser(provider, 'Wallet');
    vi.setSystemTime(Date.now() + connectTimeoutForProvider(provider) + 1);
    host.document.dispatchEvent(new Event('visibilitychange'));
    expect(await pending).toMatchObject({ success: false, cancelled: false });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('does not open a prompt when an extension probe resumes in a background tab', async () => {
    vi.stubGlobal('document', { visibilityState: 'hidden' });
    const provider = { getAccounts: async () => [], requestAccounts: vi.fn() };
    expect(await connectProviderForUser(provider, 'Wallet')).toMatchObject({ success: false });
    expect(provider.requestAccounts).not.toHaveBeenCalled();
  });

  it('allows the usual extension fallback when discovery stalls in a foreground tab', async () => {
    const provider = { getAccounts: () => delayed().promise, requestAccounts: vi.fn(async () => ['fixture']) };
    const result = connectProviderForUser(provider, 'Wallet');
    await vi.advanceTimersByTimeAsync(2500);
    expect(await result).toEqual({ success: true, address: 'fixture' });
    expect(provider.requestAccounts).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('rejects malformed account data instead of remembering one character or an object', async () => {
    for (const response of ['fixture', [{ unrelated: true }], ['  ']]) {
      const provider = { requestAccounts: async () => response };
      expect(await connectProviderForUser(provider, 'Wallet')).toMatchObject({ success: false });
    }
  });

  it.each(['abort', 'suspend', 'same', 'mismatch'])('network selection after %s checks the live deadline', async cause => {
    const read = delayed();
    const signal = new AbortController();
    const provider = { getNetwork: () => read.promise, switchNetwork: vi.fn() };
    const pending = selectProviderNetwork(provider, 'kaspa_mainnet', signal.signal, Date.now() + 100);
    if (cause === 'abort') signal.abort();
    if (cause === 'suspend') vi.setSystemTime(Date.now() + 100);
    read.reply(cause === 'same' ? 'mainnet' : 'testnet-10');
    await pending;
    expect(provider.switchNetwork).toHaveBeenCalledTimes(cause === 'mismatch' ? 1 : 0);
  });
});
