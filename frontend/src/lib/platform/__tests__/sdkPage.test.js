import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const SRC = readFileSync(join(process.cwd(), 'public/site-sdk/v1.js'), 'utf8');

function boot(handlers, calls) {
  const listeners = [];
  const win = { addEventListener: (t, fn) => { if (t === 'message') listeners.push(fn); }, parent: null };
  win.parent = { postMessage: (msg) => {
    calls.push(msg);
    if (!msg.method) return;
    Promise.resolve().then(async () => {
      let out;
      try { out = { cvx: 1, id: msg.id, ok: true, result: await handlers[msg.method](msg.params) }; } catch (e) { out = { cvx: 1, id: msg.id, ok: false, error: e.message }; }
      listeners.forEach((fn) => fn({ source: win.parent, data: out }));
    });
  } };
  new Function('window', 'setTimeout', 'clearTimeout', SRC)(win, setTimeout, clearTimeout);
  win.emit = (event, data) => listeners.forEach((fn) => fn({ source: win.parent, data: { cvx: 1, event, data } }));
  return win;
}

describe('Covex.page in the site SDK (integrated shell)', () => {
  it('only requests a clipboard write for the explicit copy action', async () => {
    const calls = [];
    const card = { url: 'https://covex.invalid/covenant/e/example', image: 'card.png' };
    const { Covex } = boot({ 'page.share': async () => ({ ...card, copied: false }) }, calls);
    expect(await Covex.page.shareCard()).toEqual(card);
    expect(await Covex.page.share()).toEqual({ ...card, copied: false });
    expect(calls.filter(m => m.method === 'page.share').map(m => m.params)).toEqual([{ copy: false }, {}]);
  });
  it('asks for info, share, details and theme over the bridge', async () => {
    const calls = [];
    const win = boot({
      'page.info': async () => ({ name: 'E', locked_sompi: '100000000' }),
      'page.share': async () => ({ url: 'https://covex.studio/studio/c/x' }),
      'page.details': async () => true,
      'page.theme': async (v) => ({ theme: v, fell_back: false }),
    }, calls);
    const C = win.Covex;
    expect(await C.page.info()).toEqual({ name: 'E', locked_sompi: '100000000' });
    expect((await C.page.share()).url).toMatch(/studio\/c\/x$/);
    await C.page.details('coins');
    expect(calls.find((m) => m.method === 'page.details').params).toEqual({ part: 'coins' });
    await C.page.theme({ bg: '#000' });
    expect(calls.find((m) => m.method === 'page.theme').params).toEqual({ bg: '#000' });
  });
  it('calls info listeners when the page sends new values, and stops on unsubscribe', () => {
    const win = boot({}, []);
    const seen = [];
    const off = win.Covex.page.on('info', (i) => seen.push(i.locked_sompi));
    win.emit('info', { locked_sompi: '1' });
    off();
    win.emit('info', { locked_sompi: '2' });
    expect(seen).toEqual(['1']);
  });
  it('connectOnTap calls wallet.connect inside the tap', async () => {
    const calls = [];
    const win = boot({ 'wallet.connect': async () => ({ address: 'kaspa:q' }) }, calls);
    let tap = null;
    const el = { addEventListener: (t, f) => { if (t === 'click') tap = f; }, removeEventListener: () => { tap = null; } };
    const got = [];
    const stop = win.Covex.wallet.connectOnTap(el, (r, e) => got.push(r || e));
    tap({ preventDefault() {} });
    await new Promise((r) => setTimeout(r, 5));
    expect(calls.filter((m) => m.method === 'wallet.connect').length).toBe(1);
    expect(got).toEqual([{ address: 'kaspa:q' }]);
    stop();
    expect(tap).toBeNull();
  });
});
