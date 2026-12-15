// legalGate.js - the action-triggered legal acknowledgment gate.
//
// Until 2026-08-12 the acknowledgment was a wall: LegalModal blocked EVERY first
// visit before any content rendered (the design review's top finding - visitors
// met legal friction before seeing any value). Owner-approved rework: browsing
// is read-only and free; the acknowledgment is required exactly when the
// visitor initiates a transactional action - connecting a wallet, signing a
// spend, or starting a deploy/payment - and is remembered once given (same
// localStorage key as the old wall, so previously acknowledged visitors are
// never re-asked).
//
// Fail-closed by construction: requireAcceptance() resolves false (the caller
// MUST refuse its action) when the visitor dismisses the modal AND when no
// gate host is mounted. There is no code path where an unacknowledged
// transactional action proceeds because the gate was missing.
//
// The gated entry points: wallet connect (extension + in-browser lanes),
// co-signing a multiparty spend, starting an enforced deploy, and opening the
// tier payment sheet (Pricing.handlePay - a complete pay path even with no
// wallet connected, so the wallet-lane gates cannot cover it; found by the
// iter-03 hostile critic). The /recover offline claim flow is deliberately
// NOT gated: it is the non-custodial escape hatch ("claim your funds even if
// Covex is permanently offline") and a Covex-side gate on it would contradict
// the promise it exists to prove.

export const TERMS_ACCEPTED_KEY = 'covex_terms_accepted';

// Private-mode fallback: localStorage can be unwritable; remember acceptance
// in-memory so one acknowledgment covers the session instead of re-prompting
// on every action.
let sessionAccepted = false;

let host = null; // () => Promise<boolean>, registered by the mounted LegalGateHost

export function isAccepted() {
  if (sessionAccepted) return true;
  try { return localStorage.getItem(TERMS_ACCEPTED_KEY) === '1'; } catch { return false; }
}

export function markAccepted() {
  sessionAccepted = true;
  try { localStorage.setItem(TERMS_ACCEPTED_KEY, '1'); } catch { /* private mode: in-memory only */ }
}

// The mounted LegalGateHost registers itself here. Returns the unregister
// function; a stale host never clobbers a newer one.
export function registerGateHost(fn) {
  host = fn;
  return () => { if (host === fn) host = null; };
}

export function requireAcceptance({ onAcceptGesture } = {}) {
  if (isAccepted()) {
    try {
      return Promise.resolve(typeof onAcceptGesture !== 'function' || onAcceptGesture() !== false);
    } catch {
      return Promise.resolve(false);
    }
  }
  if (!host) return Promise.resolve(false); // fail closed: no host, no action
  return host({ onAcceptGesture });
}

// Test hook: clears module state between cases (host registry + session flag).
export function __resetForTests() {
  host = null;
  sessionAccepted = false;
}
