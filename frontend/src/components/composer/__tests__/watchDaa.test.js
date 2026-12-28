import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { watchCurrentDaa } from '../useNowDaa.js';
import { daaReached, fetchNowDaa, readChainTip } from '../../../lib/composer/nowDaa.js';

const app = vi.hoisted(() => ({ network: 'mainnet', switchNetwork: null }));
vi.mock('../../WalletContext', () => ({
  getCurrentNetwork: () => app.network,
  onNetworkChange: (listener) => {
    app.switchNetwork = listener;
    return () => { app.switchNetwork = null; };
  },
}));

const reply = (net, tip, age = 1) => ({
  ok: true, json: async () => ({ network: net, node_connected: true, node_sync: {
    [net]: { connected: true, stalled: false, last_ok_age_secs: age, tip_daa: tip },
  } }),
});

describe('DAA reads used for action availability', () => {
  let stop, latest, requests, reads;
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(1000000);
    app.network = 'mainnet';
    latest = undefined;
    reads = [];
    requests = [];
    vi.stubGlobal('document', Object.assign(new EventTarget(), { hidden: false }));
    vi.stubGlobal('window', new EventTarget());
    vi.stubGlobal('fetch', vi.fn((url, opts) => new Promise(resolve => requests.push({ ...opts, url, resolve }))));
  });
  const start = (expected, refreshMs) => {
    stop = watchCurrentDaa((v) => { reads.push(v); latest = v; }, expected, refreshMs);
  };
  afterEach(() => {
    stop?.();
    stop = null;
    expect(vi.getTimerCount()).toBe(0);
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });
  it('checks reachability at mount even if the device reports no internet connection', async () => {
    window.navigator = {onLine:false};
    start('mainnet',4000);
    expect(requests).toHaveLength(1);
    requests[0].resolve(reply('mainnet',210,300));
    await vi.advanceTimersByTimeAsync(0);
    expect(latest.state).toBe('unavailable');
    await vi.advanceTimersByTimeAsync(4000);
    requests[1].resolve(reply('mainnet',211));
    await vi.advanceTimersByTimeAsync(0);
    expect(latest).toMatchObject({state:'live', nowDaa:211});
    window.dispatchEvent(new Event('offline'));
    expect(latest.state).toBe('unavailable');
    await vi.advanceTimersByTimeAsync(8000);
    expect(requests).toHaveLength(2);
  });
  it.each([4000, 15000])('invalidates an old table or draw reading on the next %i ms poll', async refreshMs => {
    start('mainnet', refreshMs);
    requests[0].resolve(reply('mainnet', 210));
    await vi.advanceTimersByTimeAsync(refreshMs - 1);
    expect(daaReached(latest, 210)).toBe(true);
    expect(requests).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(requests).toHaveLength(2);
    requests[1].resolve({ ok:true, json:async () => ({network:'mainnet', node_connected:true, node_sync:{mainnet:{
      connected:true, tip_daa:211, stalled:false, behind_daa:2001, scanned_unchanged_secs:301, last_ok_age_secs:2,
    }}}) });
    await vi.advanceTimersByTimeAsync(1);
    expect(daaReached(latest, 210)).toBeNull();
    expect(latest.reason).toContain('2 seconds ago');
  });
  it('stays unavailable through offline focus and timer ticks until a new connection sample', async () => {
    start();
    window.dispatchEvent(new Event('offline'));
    window.dispatchEvent(new Event('focus'));
    window.dispatchEvent(new Event('pageshow'));
    document.dispatchEvent(new Event('visibilitychange'));
    requests[0].resolve(reply('mainnet', 444));
    await vi.advanceTimersByTimeAsync(61000);
    expect(requests).toHaveLength(1);
    expect(daaReached(latest, 444)).toBeNull();
    window.dispatchEvent(new Event('online'));
    window.dispatchEvent(new Event('pageshow'));
    expect(requests).toHaveLength(2);
    requests[1].resolve(reply('mainnet', 445));
    await vi.advanceTimersByTimeAsync(1);
    expect(daaReached(latest, 445)).toBe(true);
  });
  it('cancels superseded checks, ignores late replies and reads the selected network only', async () => {
    start();
    expect(requests[0].cache).toBe('no-store');
    app.network = 'testnet-12';
    app.switchNetwork(app.network);
    expect(requests[0].signal.aborted).toBe(true);
    requests[1].resolve(reply('testnet-12', 209));
    requests[0].resolve(reply('mainnet', 210));
    await vi.advanceTimersByTimeAsync(1);
    expect(daaReached(latest, '209')).toBe(true);
    expect(daaReached(latest, '210')).toBe(false);
    expect(daaReached(latest, '209.0000000000001')).toBeNull();
    expect(daaReached(latest, '18446744073709551615')).toBe(false);
    expect(daaReached(latest, '18446744073709551616')).toBeNull();
    expect(latest.network).toBe(app.network);
    app.switchNetwork(app.network);
    expect(requests).toHaveLength(2);
  });
  it('does not use a tip for another network or a cached status on resume', async () => {
    start('mainnet');
    requests[0].resolve(reply('mainnet', 210));
    await vi.advanceTimersByTimeAsync(1);
    document.hidden = true;
    document.dispatchEvent(new Event('visibilitychange'));
    expect(daaReached(latest, 210)).toBeNull();
    await vi.advanceTimersByTimeAsync(150000);
    expect(requests).toHaveLength(1);
    document.hidden = false;
    window.dispatchEvent(new Event('pageshow'));
    window.dispatchEvent(new Event('focus'));
    document.dispatchEvent(new Event('visibilitychange'));
    expect(requests).toHaveLength(2);
    requests[1].resolve(reply('mainnet', 211));
    await vi.advanceTimersByTimeAsync(1);
    expect(daaReached(latest, 211)).toBe(true);
    app.network = 'testnet-12';
    app.switchNetwork(app.network);
    expect(latest.state).toBe('unavailable');
    expect(requests).toHaveLength(2);
  });
  it('expires the reading early when the node has already used up most of the age budget', async () => {
    start();
    requests[0].resolve(reply('mainnet', 211, 119));
    await vi.advanceTimersByTimeAsync(100);
    expect(daaReached(latest, 211)).toBe(true);
    await vi.advanceTimersByTimeAsync(904);
    expect(daaReached(latest, 211)).toBeNull();
    expect(requests).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(8001);
    expect(requests[1].signal.aborted).toBe(true);
    expect(latest.reason).toMatch(/expired/);
    const count = reads.length;
    stop();
    stop = null;
    window.dispatchEvent(new Event('focus'));
    expect(app.switchNetwork).toBeNull();
    expect(reads).toHaveLength(count);
  });
  it('bounds unresponsive body reads and rejects a missing network identifier', async () => {
    const pending = fetchNowDaa(app.network);
    requests[0].resolve({ ok: true, json: () => new Promise(() => {}) });
    await vi.advanceTimersByTimeAsync(8001);
    expect((await pending).state).toBe('unavailable');
    const tip = readChainTip(app.network);
    requests[1].resolve({ ok: true, json: async () => ({ node_sync: (await reply('mainnet', 12).json()).node_sync }) });
    await expect(tip).rejects.toThrow(/network/);
  });
});
