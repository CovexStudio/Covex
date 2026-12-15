// Versions are the dates printed on the approved documents. Do not invent a policy.

import { markAccepted } from './legalGate.js';

export const WELCOME_KEY = 'covex.welcome.v1';

export const WELCOME_DOCUMENTS = Object.freeze({
  terms: Object.freeze({
    id: 'terms',
    title: 'Terms and Conditions',
    href: '/terms',
    version: '1.7',
    effective: '2026-12-07',
    required: true,
  }),
  risk: Object.freeze({
    id: 'risk',
    title: 'Risk Disclosure',
    href: '/risk',
    version: '1.7',
    effective: '2026-12-07',
    required: true,
  }),
  privacy: Object.freeze({
    id: 'privacy',
    title: 'Privacy Policy',
    href: '/privacy',
    version: '1.7',
    effective: '2026-12-07',
    required: false,
  }),
});

// These routes stay reachable before acceptance so a visitor can read the
// documents they are asked to accept, and so /recover remains the non-custodial
// escape path. They are not a pass into Explore, Build, or Markets.
export const WELCOME_OPEN_PATHS = Object.freeze(['/recover', '/terms', '/privacy', '/risk']);

let sessionAcceptance = null;

function versionsMatch(record) {
  return !!record
    && typeof record === 'object'
    && record.terms === WELCOME_DOCUMENTS.terms.version
    && record.risk === WELCOME_DOCUMENTS.risk.version;
}

export function isWelcomeOpenPath(pathname) {
  return WELCOME_OPEN_PATHS.includes(String(pathname || ''));
}

export function welcomeAcceptedRecord({ privacyAck = true, acceptedAt = '2026-12-07T00:00:00.000Z' } = {}) {
  return {
    terms: WELCOME_DOCUMENTS.terms.version,
    risk: WELCOME_DOCUMENTS.risk.version,
    privacyAck: privacyAck ? WELCOME_DOCUMENTS.privacy.version : '',
    acceptedAt,
  };
}

export function welcomeAcceptedFlag(options) {
  return JSON.stringify(welcomeAcceptedRecord(options));
}

export function readWelcomeAcceptance() {
  if (versionsMatch(sessionAcceptance)) return sessionAcceptance;
  try {
    const raw = localStorage.getItem(WELCOME_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!versionsMatch(parsed)) return null;
    sessionAcceptance = parsed;
    markAccepted();
    return parsed;
  } catch {
    return null;
  }
}

export function saveWelcomeAcceptance({ terms, risk, privacyAck }) {
  if (!terms || !risk) return { ok: false, persistence: 'none' };
  const record = {
    terms: WELCOME_DOCUMENTS.terms.version,
    risk: WELCOME_DOCUMENTS.risk.version,
    privacyAck: privacyAck ? WELCOME_DOCUMENTS.privacy.version : '',
    acceptedAt: new Date().toISOString(),
  };
  sessionAcceptance = record;
  markAccepted();
  try {
    localStorage.setItem(WELCOME_KEY, JSON.stringify(record));
    const stored = localStorage.getItem(WELCOME_KEY);
    if (stored !== JSON.stringify(record)) return { ok: true, persistence: 'session', record };
    return { ok: true, persistence: 'stored', record };
  } catch {
    return { ok: true, persistence: 'session', record };
  }
}

export function __resetWelcomeConsentForTests() {
  sessionAcceptance = null;
}

export const WELCOME_NOTICE_KEY = 'cvx.welcome.notice.dismissed';

export function storageIsPrivate() {
  try {
    if (typeof localStorage === 'undefined') return true;
    const probe = 'cvx.welcome.probe';
    localStorage.setItem(probe, '1');
    const ok = localStorage.getItem(probe) === '1';
    localStorage.removeItem(probe);
    return !ok;
  } catch {
    return true;
  }
}

export function welcomeNoticeDismissed() {
  // Remembered across visits (owner 2026-12-09 09:02). The session copy covers browsers that
  // refuse localStorage, and dismissals saved before the change.
  try {
    if (localStorage.getItem(WELCOME_NOTICE_KEY) === '1') return true;
  } catch { /* no localStorage */ }
  try {
    return sessionStorage.getItem(WELCOME_NOTICE_KEY) === '1';
  } catch {
    return false;
  }
}

export function dismissWelcomeNotice() {
  try {
    localStorage.setItem(WELCOME_NOTICE_KEY, '1');
  } catch { /* private window */ }
  try {
    sessionStorage.setItem(WELCOME_NOTICE_KEY, '1');
  } catch { /* private window: hide for this render only */ }
}
