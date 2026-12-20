// an in page Connect button must open exactly one wallet drawer.
import { describe, it, expect, vi } from 'vitest';
import { registerDrawerOpener, dispatchDrawerOpen, walletBalanceText } from '../../lib/walletButtonHelpers.js';

vi.stubGlobal("window", new EventTarget());

describe("wallet drawer open signal", () => {
  it('opens only the visible WalletButton drawer', () => {
    const hidden = { open: vi.fn(), visible: () => false };
    const shown = { open: vi.fn(), visible: () => true };
    const page = { open: vi.fn(), visible: () => false };
    const offs = [registerDrawerOpener(hidden), registerDrawerOpener(shown), registerDrawerOpener(page)];
    window.dispatchEvent(new CustomEvent('covex:open-wallet-drawer'));
    expect(shown.open).toHaveBeenCalledTimes(1);
    expect(hidden.open).not.toHaveBeenCalled();
    expect(page.open).not.toHaveBeenCalled();
    offs.forEach((off) => off());
  });
  it('falls back to the newest one when none is visible, and never opens two', () => {
    const a = { open: vi.fn(), visible: () => false };
    const b = { open: vi.fn(), visible: () => { throw new Error('gone'); } };
    const offs = [registerDrawerOpener(a), registerDrawerOpener(b)];
    window.dispatchEvent(new CustomEvent('covex:open-wallet-drawer'));
    expect(a.open.mock.calls.length + b.open.mock.calls.length).toBe(1);
    expect(b.open).toHaveBeenCalledTimes(1);
    offs.forEach((off) => off());
  });
  it('does nothing and stops listening when every button unmounts', () => {
    const a = { open: vi.fn(), visible: () => true };
    registerDrawerOpener(a)();
    window.dispatchEvent(new CustomEvent('covex:open-wallet-drawer'));
    expect(a.open).not.toHaveBeenCalled();
    expect(dispatchDrawerOpen()).toBe(false);
  });
});

describe('wallet balance text', () => {
  it('distinguishes one sompi from zero and preserves the exact panel balance', () => {
    expect(walletBalanceText(0)).toEqual({ compact:'0', exact:'0' });
    expect(walletBalanceText(1)).toEqual({ compact:'<0.01', exact:'0.00000001' });
    expect(walletBalanceText(100000000)).toEqual({ compact:'1', exact:'1' });
    expect(walletBalanceText(99999999)).toEqual({ compact:'≈1', exact:'0.99999999' });
    expect(walletBalanceText(Number.MAX_SAFE_INTEGER).exact).toBe('90071992.54740991');
  });
  it('does not present malformed or missing balances as zero', () => {
    for (const bad of [null, undefined, -1, 0.1, NaN, Number.MAX_SAFE_INTEGER + 1]) {
      expect(walletBalanceText(bad)).toBeNull();
    }
  });
});
