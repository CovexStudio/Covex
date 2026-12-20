import { inRequestWindow } from './approvalWindow.js';
// Covenant ownership proof for Studio/FIX edits.
//
// The backend requires a wallet signature over a server-issued challenge before
// it will save a terminal-config for an indexed covenant (creator addresses are
// public, so a signature is the only real proof of control). This helper fetches
// the challenge, signs the exact message, and returns the fields the backend
// verifies: { signer_address, signature, nonce }.
//
// signMessage comes from useWallet(); it handles both extension wallets (real
// Kaspa schnorr) and the dev wallet (schnorr via kaspa-wasm). Throws on failure
// so callers can surface a clear "signature required" message instead of a
// silent rejection.
import { apiUrl } from './apiBase';

export const TERMINAL_CONFIG_FIELDS = Object.freeze([
  'name',
  'description',
  'fee_percent',
  'pot_return_percent',
  'reusable',
  'allow_topups',
  'custom_ui_code',
  'theme',
  'puck_data',
  'disclosure',
  'surface',
  'resolution_mode',
  'custom_oracle_key',
  'game_type',
]);

function jsonWireValue(value) {
  if (value === undefined) return null;
  const encoded = JSON.stringify(value);
  if (encoded === undefined) return null;
  return JSON.parse(encoded);
}

/** Normalize absent editable fields to null so the browser and server hash the
 * same semantic request even though JSON.stringify normally omits undefined. */
export function normalizeTerminalConfigPayload(payload = {}) {
  return Object.fromEntries(
    TERMINAL_CONFIG_FIELDS.map((field) => [field, jsonWireValue(payload[field])]),
  );
}

/** Stable JSON with recursively sorted object keys. Arrays remain ordered. */
export function canonicalJson(value) {
  if (value === null) return 'null';
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (typeof value === 'object') {
    return `{${Object.keys(value).sort().map((key) => (
      `${JSON.stringify(key)}:${canonicalJson(value[key])}`
    )).join(',')}}`;
  }
  return JSON.stringify(value);
}

export async function terminalConfigDigest(payload) {
  if (!globalThis.crypto?.subtle) {
    throw new Error('This browser cannot securely bind the page content to a wallet signature.');
  }
  const canonical = canonicalJson(normalizeTerminalConfigPayload(payload));
  const digest = await globalThis.crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(canonical),
  );
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export async function signCovenantOwnership(
  covenantId,
  address,
  signMessage,
  options = undefined,
) {
  if (!address) throw new Error('Connect the creator wallet first.');
  if (typeof signMessage !== 'function') throw new Error('This wallet cannot sign messages.');

  let challengePath = `/terminal-config-challenge/${encodeURIComponent(covenantId)}`;
  let contentDigest;
  let expectedRevision;
  if (options && Object.prototype.hasOwnProperty.call(options, 'payload')) {
    expectedRevision = options.expectedRevision;
    if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0) {
      throw new Error('The page revision is invalid. Reload the editor before publishing.');
    }
    contentDigest = await terminalConfigDigest(options.payload);
    const query = new URLSearchParams({
      digest: contentDigest,
      revision: String(expectedRevision),
    });
    challengePath += `?${query.toString()}`;
  }

  const signal = options?.signal;
  const get = options?.fetchImpl || globalThis.fetch;
  const d = await inRequestWindow(async active => {
    const response = await get(apiUrl(challengePath), { signal: active, cache: 'no-store', redirect: 'error' });
    if (!response.ok) throw new Error('Could not get an ownership challenge from the server.');
    return response.json();
  }, 15_000, 'The ownership challenge timed out. Check your connection and try again.', signal);
  const nonce = typeof d?.nonce === 'string' ? d.nonce : '';
  const expectedMessage = contentDigest
    ? `covex-config-v2:${covenantId}:${expectedRevision}:${contentDigest}:${nonce}`
    : `covex-config:${covenantId}:${nonce}`;
  const message = d?.message || expectedMessage;
  if (!nonce || message !== expectedMessage) {
    throw new Error('The server returned an invalid ownership challenge. Nothing was signed.');
  }

  const signature = await inRequestWindow(active => signMessage(message, null, active),
    180_000, 'Page approval expired. Request a new review to publish.', signal);
  signal?.throwIfAborted();
  if (!signature) throw new Error('Wallet did not return a signature.');

  return {
    signer_address: address,
    signature,
    nonce,
    ...(contentDigest ? {
      expected_revision: expectedRevision,
      content_digest: contentDigest,
    } : {}),
  };
}

// Market-resolution proof. The backend (C2) only lets the recorded market creator
// reveal a winning outcome, and requires a wallet signature over
// `covex-market-resolve:{market_id}:{outcome}:{nonce}` by that creator address.
// The nonce is caller-chosen (the reveal carries it in the signed message for
// freshness), so we generate one client-side. Returns the fields the backend
// verifies: { signer_address, signature, nonce }.
export async function signMarketResolve(marketId, outcome, address, signMessage) {
  if (!address) throw new Error('Connect the market creator wallet first.');
  if (typeof signMessage !== 'function') throw new Error('This wallet cannot sign messages.');

  const nonce =
    (typeof crypto !== 'undefined' && crypto.randomUUID)
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.floor(Math.random() * 1e9)}`;
  const message = `covex-market-resolve:${marketId}:${outcome}:${nonce}`;

  const signature = await signMessage(message);
  if (!signature) throw new Error('Wallet did not return a signature.');

  return { signer_address: address, signature, nonce };
}
