// grokbot3 CC-13 (owner t102u): connecting a wallet must always bring the player back to the
// exact event page (path, tab, query and scroll), never to home or Explore.
//
// The event tab itself never navigates during a connect: Covex Wallet opens in its own named
// window or phone tab ('covex-wallet'). The one way a player could still land on home was the
// wallet's own "Open Covex" link, which loads https://covex.studio inside that wallet tab. So the
// click that opens the wallet records where the player was, and a page that boots inside the
// wallet's window with a fresh record goes straight back to that event.

const KEY = 'covex.connectReturn.v1';
const SCROLL_KEY = 'covex.connectReturn.scroll';
const WALLET_WINDOW_NAME = 'covex-wallet';
export const RETURN_MAX_AGE_MS = 30 * 60 * 1000;

function safePath(p) {
  const s = String(p || '');
  // Same origin paths only: one leading slash, never protocol relative.
  return s.startsWith('/') && !s.startsWith('//') && !/[\r\n]/.test(s) ? s : null;
}

export function saveReturnPath(win = typeof window !== 'undefined' ? window : null) {
  try {
    if (!win || win.name === WALLET_WINDOW_NAME) return false;
    const path = safePath(win.location.pathname + win.location.search + win.location.hash);
    if (!path) return false;
    win.localStorage.setItem(KEY, JSON.stringify({ path, scrollY: Math.round(win.scrollY || 0), t: Date.now() }));
    return true;
  } catch { return false; }
}

export function readReturnPath(win, now = Date.now()) {
  try {
    const rec = JSON.parse(win.localStorage.getItem(KEY) || 'null');
    if (!rec || typeof rec !== 'object') return null;
    const path = safePath(rec.path);
    if (!path || !(now - Number(rec.t) >= 0 && now - Number(rec.t) <= RETURN_MAX_AGE_MS)) return null;
    return { path, scrollY: Math.max(0, Number(rec.scrollY) || 0) };
  } catch { return null; }
}

/** Run once at boot. Returns the path it sent the window to, or null. */
export function restoreReturnPathOnBoot(win = typeof window !== 'undefined' ? window : null) {
  if (!win) return null;
  try {
    const pending = Number(win.sessionStorage.getItem(SCROLL_KEY));
    if (pending > 0) {
      win.sessionStorage.removeItem(SCROLL_KEY);
      const go = () => { try { win.scrollTo(0, pending); } catch { /* ignore */ } };
      win.setTimeout(go, 600); win.setTimeout(go, 1800);
    }
    if (win.name !== WALLET_WINDOW_NAME) return null;
    // This page loaded inside the wallet's own window. Drop the name so the next Connect never
    // mistakes this site tab for the wallet window and navigates it.
    win.name = '';
    const rec = readReturnPath(win);
    const here = win.location.pathname + win.location.search + win.location.hash;
    if (!rec || rec.path === here) return null;
    win.localStorage.removeItem(KEY);
    if (rec.scrollY > 0) win.sessionStorage.setItem(SCROLL_KEY, String(rec.scrollY));
    win.location.replace(rec.path);
    return rec.path;
  } catch { return null; }
}
