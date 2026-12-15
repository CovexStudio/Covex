// walletConnect.js - the SINGLE place the frontend decides whether the Kaspire
// mobile (WalletConnect) path is available, and what to say when it is not.
//
// Sibling of apiBase.js and siteOrigin.js, same shape and same reason: one
// import.meta.env read, in one module, so no surface hardcodes a build-time
// assumption. What it answers is narrower than either of those:
//
//   apiBase.js       "where do I send backend calls?"          VITE_API_BASE
//   siteOrigin.js    "what absolute URL am I served from?"     VITE_SITE_ORIGIN
//   walletConnect.js "can this build pair with Kaspire?"       VITE_WALLETCONNECT_PROJECT_ID
//
// WHY THE ANSWER IS CURRENTLY ALWAYS NO, and why that is written as code rather
// than left as a TODO: Kaspire really does publish a WalletConnect v2 contract
// for third-party dApps, and lib/walletAdapters.js carries the translated,
// tested version of it (adaptKaspireWalletConnect). What does NOT exist yet is a
// pairing transport in this bundle, a project id in this build, and a single
// covenant signature anybody has watched travel this path and come back. The
// wallet layer's standing rule is that a capability is false until it has been
// seen working, never "probably", so the picker renders the row DISABLED and
// says which of those three pieces is missing instead of offering a button that
// cannot finish.
//
// The reason strings below are what the user reads. Keep them specific: "not
// supported" teaches nobody anything, and the whole point of showing the row at
// all is that a phone visitor learns the path exists and what it is waiting on.

import { KASPIRE_WC_REMAINING } from './walletAdapters.js';

/**
 * The project id this build was compiled with, or '' when it was not given one.
 *
 * Trimmed, because a variable set to whitespace in a .env file is the same thing
 * as an unset one and must not read as configured.
 */
export const WALLETCONNECT_PROJECT_ID = String(
  import.meta.env.VITE_WALLETCONNECT_PROJECT_ID || ''
).trim();

/** Was a project id configured for this build? */
export function hasWalletConnectProjectId() {
  return WALLETCONNECT_PROJECT_ID.length > 0;
}

/**
 * Does this bundle carry a WalletConnect pairing transport?
 *
 * Hardcoded false, and deliberately a named function rather than an inline
 * `false`: it is the one line that flips when the sign-client dependency and the
 * pairing flow land, and having it here means the picker copy, the connect
 * refusal, and the tests all move together when it does.
 */
export function hasWalletConnectTransport() {
  return false;
}

/**
 * Can this build actually pair with Kaspire on a phone right now?
 *
 * @returns {{ enabled: boolean, reason: string|null, missing: string[] }}
 *          `reason` is user-facing copy and is null only when enabled is true.
 *          `missing` is the machine-readable list, for tests and for anyone
 *          adding the next piece.
 */
export function kaspireMobileAvailability() {
  const missing = [];
  if (!hasWalletConnectTransport()) missing.push('transport');
  if (!hasWalletConnectProjectId()) missing.push('projectId');
  if (missing.length === 0) return { enabled: true, reason: null, missing };

  // Lead with the build-configuration gap when that is the only thing left,
  // because it is the one a deployer can fix without touching code.
  const reason = missing.includes('transport')
    ? 'Kaspire publishes a WalletConnect contract for Kaspa dApps, and Covex has translated it, '
      + 'but this build ships no pairing transport and no covenant signature has been seen travel '
      + 'it end to end yet. Signing on this phone works with the in-browser key above.'
    : 'This build has no WalletConnect project id configured, so it cannot open a Kaspire session. '
      + 'Signing on this phone works with the in-browser key above.';

  return { enabled: false, reason, missing };
}

/**
 * The same gap, as a short list for a developer-facing surface or a test.
 * Sourced from walletAdapters so the two cannot disagree about what is left.
 */
export function kaspireMobileRemaining() {
  return [...KASPIRE_WC_REMAINING];
}
