// Install and launch the Covex desktop PWA. beforeinstallprompt fires once at
import { siteUrl } from './siteOrigin.js';
// page load, before React mounts, so this module captures it at import time.

export const COVEX_APP_PROTOCOL = 'web+covex://open';
export const COVEX_APP_INSTALLED_KEY = 'covex.app.installed';

let deferredPrompt = null;
let appInstalled = false;
const subscribers = new Set();

function notify() {
  subscribers.forEach((fn) => fn());
}

function rememberInstalled() {
  appInstalled = true;
  try { localStorage.setItem(COVEX_APP_INSTALLED_KEY, '1'); } catch { /* private mode */ }
}

if (typeof window !== 'undefined') {
  try {
    if (localStorage.getItem(COVEX_APP_INSTALLED_KEY) === '1') appInstalled = true;
  } catch { /* private mode */ }
  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault();
    deferredPrompt = event;
    notify();
  });
  window.addEventListener('appinstalled', () => {
    deferredPrompt = null;
    rememberInstalled();
    notify();
  });
}

export function subscribeInstallState(fn) {
  subscribers.add(fn);
  return () => subscribers.delete(fn);
}

export function readInstallState() {
  return {
    promptReady: Boolean(deferredPrompt) && !appInstalled,
    installed: appInstalled,
  };
}

export function isStandaloneDisplay() {
  if (typeof window === 'undefined') return false;
  return Boolean(
    window.matchMedia?.('(display-mode: standalone)')?.matches
    || window.navigator?.standalone === true,
  );
}

export function isIosDevice(ua = typeof navigator !== 'undefined' ? navigator.userAgent : '') {
  const text = String(ua || '');
  const touch = typeof navigator !== 'undefined' ? Number(navigator.maxTouchPoints || 0) > 0 : false;
  return /iPad|iPhone|iPod/.test(text) || (typeof navigator !== 'undefined' && navigator.platform === 'MacIntel' && touch);
}

export function computerInstallPlace(ua = typeof navigator !== 'undefined' ? navigator.userAgent : '') {
  const text = String(ua || '');
  if (/Windows/i.test(text)) return 'the Start menu';
  if (/Mac OS X|Macintosh/i.test(text)) return 'Applications and the Dock';
  return 'your applications list';
}

export async function promptInstall() {
  const event = deferredPrompt;
  if (!event) return { outcome: 'unavailable' };
  try {
    event.prompt();
    const choice = await event.userChoice;
    deferredPrompt = null;
    if (choice && choice.outcome === 'accepted') rememberInstalled();
    notify();
    return { outcome: choice?.outcome || 'dismissed' };
  } catch {
    deferredPrompt = null;
    notify();
    return { outcome: 'dismissed' };
  }
}

export function launchInstalledApp() {
  if (typeof window === 'undefined') return false;
  try {
    const protocol = window.open(COVEX_APP_PROTOCOL, 'covex-app');
    if (protocol) return true;
  } catch { /* protocol not registered yet */ }
  try {
    const app = window.open(siteUrl('/?app=open'), 'covex-app');
    return Boolean(app);
  } catch {
    return false;
  }
}

export async function detectRelatedApp() {
  if (typeof navigator === 'undefined' || typeof navigator.getInstalledRelatedApps !== 'function') {
    return false;
  }
  try {
    const apps = await navigator.getInstalledRelatedApps();
    return Array.isArray(apps) && apps.length > 0;
  } catch {
    return false;
  }
}
