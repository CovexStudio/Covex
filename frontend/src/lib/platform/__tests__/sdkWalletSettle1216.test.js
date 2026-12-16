// sdkWalletSettle1216.test.js - the site SDK settles every wallet call: a refusal rejects with
// the wallet's words, an oversized request rejects at once, and silence ends in a clear timeout.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const SRC = readFileSync(join(process.cwd(), 'public/site-sdk/v1.js'), 'utf8');
const REFUSAL = 'This message starts like a transaction signature hash, so it is not signed as a message.';

function boot(answer) {
  const listeners = [];
  const sent = [];
  const win = { addEventListener: (t, fn) => { if (t === 'message') listeners.push(fn); }, parent: null };
  win.parent = { postMessage: (msg) => {
    sent.push(msg);
    const out = answer ? answer(msg) : undefined;
    if (out) Promise.resolve().then(() => listeners.forEach((fn) => fn({ source: win.parent, data: out })));
  } };
  new Function('window', 'setTimeout', 'clearTimeout', SRC)(win, setTimeout, clearTimeout);
  return { win, sent };
}

afterEach(() => { vi.useRealTimers(); });

describe('site SDK wallet calls always settle', () => {
  it('the guard refusal rejects with the exact words', async () => {
    const { win } = boot((m) => (m.method ? { cvx: 1, id: m.id, ok: false, error: REFUSAL } : undefined));
    await expect(win.Covex.wallet.signMessage('TransactionSigningHashECDSA test', { hash: 'sha256' })).rejects.toThrow(REFUSAL);
  });
  it('a user cancel rejects', async () => {
    const { win } = boot((m) => (m.method ? { cvx: 1, id: m.id, ok: false, error: 'The request was declined in Covex Wallet.' } : undefined));
    await expect(win.Covex.wallet.signMessage('vote:1', { hash: 'sha256' })).rejects.toThrow('The request was declined in Covex Wallet.');
  });
  it('a request over 1 MB rejects at once as too large', async () => {
    const { win, sent } = boot(() => undefined);
    const big = 'x'.repeat(1_200_000);
    await expect(win.Covex.wallet.signMessage(big)).rejects.toThrow(/too large/);
    expect(sent.length).toBe(0);
  });
  it('silence from the wallet ends in a clear timeout', async () => {
    vi.useFakeTimers();
    const { win } = boot(() => undefined);
    const p = win.Covex.wallet.signMessage('vote:1', { hash: 'sha256' });
    const settled = vi.fn();
    p.then(settled, settled);
    await vi.advanceTimersByTimeAsync(599_000);
    expect(settled).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2_000);
    await expect(p).rejects.toThrow('Covex Wallet did not answer in time, so this request was stopped. Open Covex Wallet and try again.');
  });
  it('silence on a read ends in a timeout after 30 s', async () => {
    vi.useFakeTimers();
    const { win } = boot(() => undefined);
    const p = win.Covex.wallet.address();
    const r = expect(p).rejects.toThrow('No answer from the Covex page.');
    await vi.advanceTimersByTimeAsync(30_100);
    await r;
  });
});
