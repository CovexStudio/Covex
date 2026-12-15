// walletReturn.test.js - the site half of a same-tab wallet connect: the nonce is the only thing
// that makes an address in the URL believable.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  CONNECTED_WALLET_AT_KEY, CONNECTED_WALLET_KEY, HOSTED_ADDRESS_KEY, HOSTED_WALLET_ID, WALLET_RETURN_KEY,
  WALLET_RETURN_MAX_AGE_MS, beginWalletRedirect, cancelWalletRedirect, consumeWalletReturn,
} from '../walletReturn.js';
import { buildReturnTarget } from '../../wallet/hosted/returnUrl.js';

const ADDR = `kaspa:q${'p'.repeat(60)}`;

function memoryStore() {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), has: (k) => m.has(k) };
}

function fakeWin(href) {
  const url = new URL(href);
  const win = {
    crypto: globalThis.crypto,
    sessionStorage: memoryStore(),
    localStorage: memoryStore(),
    history: { state: null, replaced: [], replaceState(_s, _t, p) { win.history.replaced.push(p); } },
    get location() { return url; },
  };
  return win;
}

describe('same-tab connect, site side', () => {
  it('leaves with a nonce and the exact page it is on', () => {
    const win = fakeWin('https://covex.studio/c/chess?tab=2#board');
    const out = beginWalletRedirect(win);
    expect(out.returnUrl).toBe('https://covex.studio/c/chess?tab=2#board');
    expect(out.nonce).toMatch(/^[0-9a-f]{32}$/);
    const rec = JSON.parse(win.sessionStorage.getItem(WALLET_RETURN_KEY));
    expect(rec.path).toBe('/c/chess?tab=2#board');
    expect(rec.nonce).toBe(out.nonce);
  });

  it('refuses to leave when the tab cannot keep a record', () => {
    const win = fakeWin('https://covex.studio/');
    win.sessionStorage = { setItem() { throw new Error('private mode'); } };
    expect(beginWalletRedirect(win)).toBeNull();
  });

  it('comes back connected: remembers the wallet and puts the page back, fragment included', () => {
    const win = fakeWin('https://covex.studio/c/chess?tab=2#board');
    const { nonce, returnUrl } = beginWalletRedirect(win);
    const back = fakeWin(buildReturnTarget(returnUrl, { status: 'ok', nonce, address: ADDR }));
    back.sessionStorage = win.sessionStorage;
    const result = consumeWalletReturn(back);
    expect(result).toEqual({ status: 'ok', address: ADDR });
    expect(back.localStorage.getItem(HOSTED_ADDRESS_KEY)).toBe(ADDR);
    expect(back.localStorage.getItem(CONNECTED_WALLET_KEY)).toBe(HOSTED_WALLET_ID);
    expect(Number(back.localStorage.getItem(CONNECTED_WALLET_AT_KEY))).toBeGreaterThan(0);
    expect(back.history.replaced).toEqual(['/c/chess?tab=2#board']);
    expect(back.sessionStorage.has(WALLET_RETURN_KEY)).toBe(false);
  });

  it('a declined connect returns to the page and remembers nothing', () => {
    const win = fakeWin('https://covex.studio/build');
    const { nonce, returnUrl } = beginWalletRedirect(win);
    const back = fakeWin(buildReturnTarget(returnUrl, { status: 'no', nonce }));
    back.sessionStorage = win.sessionStorage;
    expect(consumeWalletReturn(back)).toEqual({ status: 'no', address: null });
    expect(back.localStorage.has(HOSTED_ADDRESS_KEY)).toBe(false);
    expect(back.history.replaced).toEqual(['/build']);
  });

  it('ignores an answer with the wrong nonce (a link somebody else wrote)', () => {
    const win = fakeWin('https://covex.studio/build');
    beginWalletRedirect(win);
    const forged = fakeWin(buildReturnTarget('https://covex.studio/build', { status: 'ok', nonce: 'b'.repeat(32), address: ADDR }));
    forged.sessionStorage = win.sessionStorage;
    expect(consumeWalletReturn(forged)).toBeNull();
    expect(forged.localStorage.has(HOSTED_ADDRESS_KEY)).toBe(false);
    expect(forged.history.replaced).toEqual(['/build']);
  });

  it('ignores an answer when this tab never left, and one that is too old', () => {
    const none = fakeWin(buildReturnTarget('https://covex.studio/x', { status: 'ok', nonce: 'a'.repeat(32), address: ADDR }));
    expect(consumeWalletReturn(none)).toBeNull();
    expect(none.localStorage.has(HOSTED_ADDRESS_KEY)).toBe(false);

    const win = fakeWin('https://covex.studio/x');
    const { nonce, returnUrl } = beginWalletRedirect(win);
    const late = fakeWin(buildReturnTarget(returnUrl, { status: 'ok', nonce, address: ADDR }));
    late.sessionStorage = win.sessionStorage;
    expect(consumeWalletReturn(late, Date.now() + WALLET_RETURN_MAX_AGE_MS + 1000)).toBeNull();
    expect(late.localStorage.has(HOSTED_ADDRESS_KEY)).toBe(false);
  });

  it('leaves an ordinary page and an unrelated fragment alone', () => {
    const win = fakeWin('https://covex.studio/docs#section');
    expect(consumeWalletReturn(win)).toBeNull();
    expect(win.history.replaced).toEqual([]);
  });

  it('cancel forgets the record', () => {
    const win = fakeWin('https://covex.studio/x');
    beginWalletRedirect(win);
    cancelWalletRedirect(win);
    expect(win.sessionStorage.has(WALLET_RETURN_KEY)).toBe(false);
  });

  it('writes exactly the keys the wallet restore on page load reads', () => {
    const ctx = readFileSync(fileURLToPath(new URL('../../components/WalletContext.jsx', import.meta.url)), 'utf8');
    const prov = readFileSync(fileURLToPath(new URL('../../wallet/hosted/hostedProvider.js', import.meta.url)), 'utf8');
    expect(ctx).toContain(`'${CONNECTED_WALLET_KEY}'`);
    expect(ctx).toContain(`'${CONNECTED_WALLET_AT_KEY}'`);
    expect(prov).toContain(`'${HOSTED_ADDRESS_KEY}'`);
    const mobile = readFileSync(fileURLToPath(new URL('../mobileWallet.js', import.meta.url)), 'utf8');
    expect(mobile).toContain(`id: '${HOSTED_WALLET_ID}'`);
  });
});
