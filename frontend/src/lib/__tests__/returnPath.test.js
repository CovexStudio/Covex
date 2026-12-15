// grokbot3 CC-13 (owner t102u): connect always returns to the same event page.
import { describe, it, expect } from 'vitest';
import { saveReturnPath, readReturnPath, restoreReturnPathOnBoot, RETURN_MAX_AGE_MS } from '../returnPath.js';

function fakeWin({ name = '', path = '/studio/c/chess', search = '?tab=create', hash = '', scrollY = 420 } = {}) {
  const ls = new Map(); const ss = new Map(); const replaced = [];
  return {
    name, scrollY, replaced,
    location: { pathname: path, search, hash, replace: (p) => replaced.push(p) },
    localStorage: { getItem: (k) => (ls.has(k) ? ls.get(k) : null), setItem: (k, v) => ls.set(k, String(v)), removeItem: (k) => ls.delete(k) },
    sessionStorage: { getItem: (k) => (ss.has(k) ? ss.get(k) : null), setItem: (k, v) => ss.set(k, String(v)), removeItem: (k) => ss.delete(k) },
    setTimeout: () => 0, scrollTo: () => {},
    _ls: ls,
  };
}

describe('connect return path', () => {
  it('saves the exact event path with tab and scroll, then restores it inside the wallet window', () => {
    const site = fakeWin({ path: '/studio/c/tic_match', search: '?tab=create', scrollY: 900 });
    expect(saveReturnPath(site)).toBe(true);
    const wallet = fakeWin({ name: 'covex-wallet', path: '/', search: '' });
    wallet.localStorage = site.localStorage;
    expect(restoreReturnPathOnBoot(wallet)).toBe('/studio/c/tic_match?tab=create');
    expect(wallet.replaced).toEqual(['/studio/c/tic_match?tab=create']);
    expect(wallet.name).toBe('');
    expect(wallet.sessionStorage.getItem('covex.connectReturn.scroll')).toBe('900');
  });
  it('never redirects an ordinary tab, an old record, or a foreign path', () => {
    const site = fakeWin(); saveReturnPath(site);
    const normal = fakeWin({ path: '/', search: '' }); normal.localStorage = site.localStorage;
    expect(restoreReturnPathOnBoot(normal)).toBe(null);
    const rec = JSON.parse(site.localStorage.getItem('covex.connectReturn.v1'));
    expect(readReturnPath(site, rec.t + RETURN_MAX_AGE_MS + 1)).toBe(null);
    site.localStorage.setItem('covex.connectReturn.v1', JSON.stringify({ path: '//evil.example/x', t: Date.now() }));
    expect(readReturnPath(site)).toBe(null);
    site.localStorage.setItem('covex.connectReturn.v1', JSON.stringify({ path: 'https://evil.example/', t: Date.now() }));
    expect(readReturnPath(site)).toBe(null);
  });
  it('does not save from inside the wallet window', () => {
    expect(saveReturnPath(fakeWin({ name: 'covex-wallet' }))).toBe(false);
  });
});
