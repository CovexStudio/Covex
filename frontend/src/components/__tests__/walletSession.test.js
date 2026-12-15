import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest';
import {
  WALLET_SESSION_MAX_AGE_MS,
  touchWalletSession,
  clearWalletSession,
  isWalletSessionFresh,
} from '../WalletContext.jsx';

// THE REMEMBERED CONNECTION, and only that. The wallet extension holds its own
// lock and approves every signature itself, so what expires here is Covex's
// automatic re-attach to the wallet the user last picked, never custody and never
// an authorization to move funds.
//
// Owner directive: stay connected for a long stretch (a working day), and let the
// user end it themselves. A stored id with no clock reconnected forever on a
// borrowed machine; a short window made people re-approve a popup all day.

const KEY = 'covex_connected_wallet';
const TS = 'covex_connected_wallet_at';

// This suite runs in the node environment (no DOM), so stand up the one browser
// API these helpers touch. Keeping it here rather than switching the file to
// jsdom keeps the test about the session RULE, not about a document.
if (typeof globalThis.localStorage === 'undefined') {
  const store = new Map();
  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => { store.set(k, String(v)); },
    removeItem: (k) => { store.delete(k); },
    clear: () => { store.clear(); },
  };
}

describe('the wallet session window', () => {
  beforeEach(() => { localStorage.clear(); });
  afterEach(() => { vi.useRealTimers(); });

  it('is thirty days, because it remembers a CHOICE and guards nothing', () => {
    // Covex holds no key and the extension prompts for every signature whatever
    // this says, so a short window bought no safety: it only logged people out
    // of a preference, on a second invisible timer above the wallet's own lock.
    expect(WALLET_SESSION_MAX_AGE_MS).toBe(30 * 24 * 60 * 60 * 1000);
  });

  it('still survives a full working month of daily use', () => {
    // The window is refreshed on use, so the realistic question is not "does it
    // reach 30 days untouched" but "does returning tomorrow keep me attached".
    const t0 = 1_760_000_000_000;
    vi.setSystemTime(t0);
    touchWalletSession();
    const aDay = 24 * 60 * 60 * 1000;
    expect(isWalletSessionFresh(t0 + 7 * aDay)).toBe(true);
    expect(isWalletSessionFresh(t0 + 29 * aDay)).toBe(true);
  });

  it('is fresh right after a touch, and one millisecond before it lapses', () => {
    const t0 = 1_760_000_000_000;
    vi.setSystemTime(t0);
    touchWalletSession();
    expect(isWalletSessionFresh(t0)).toBe(true);
    expect(isWalletSessionFresh(t0 + WALLET_SESSION_MAX_AGE_MS - 1)).toBe(true);
  });

  it('has lapsed exactly at the boundary and beyond', () => {
    const t0 = 1_760_000_000_000;
    vi.setSystemTime(t0);
    touchWalletSession();
    expect(isWalletSessionFresh(t0 + WALLET_SESSION_MAX_AGE_MS)).toBe(false);
    expect(isWalletSessionFresh(t0 + WALLET_SESSION_MAX_AGE_MS + 1)).toBe(false);
  });

  it('treats a MISSING stamp as lapsed, so an id written before this existed cannot be immortal', () => {
    localStorage.setItem(KEY, 'KasWare'); // no timestamp alongside it
    expect(isWalletSessionFresh()).toBe(false);
  });

  it('treats an unparseable or non-positive stamp as lapsed', () => {
    for (const bad of ['', 'soon', 'NaN', '0', '-1']) {
      localStorage.setItem(TS, bad);
      expect(isWalletSessionFresh(), `stamp ${JSON.stringify(bad)} must not be fresh`).toBe(false);
    }
  });

  it('treats a FUTURE stamp as lapsed, so a jumped clock cannot pin the session open', () => {
    const now = 1_760_000_000_000;
    localStorage.setItem(TS, String(now + 60_000));
    expect(isWalletSessionFresh(now)).toBe(false);
  });

  it('refreshes on use, so a working day never drops out mid-task', () => {
    const t0 = 1_760_000_000_000;
    vi.setSystemTime(t0);
    touchWalletSession();
    // Eleven hours in, the tab is used again.
    const later = t0 + 11 * 60 * 60 * 1000;
    vi.setSystemTime(later);
    touchWalletSession();
    // The window now runs from the LATER touch, not the original one.
    expect(isWalletSessionFresh(later + 11 * 60 * 60 * 1000)).toBe(true);
  });

  it('clears BOTH keys, so a stamp cannot outlive the id it belonged to', () => {
    localStorage.setItem(KEY, 'KasWare');
    touchWalletSession();
    clearWalletSession();
    expect(localStorage.getItem(KEY)).toBeNull();
    expect(localStorage.getItem(TS)).toBeNull();
    expect(isWalletSessionFresh()).toBe(false);
  });
});
