// The hash inside a Kaspa P2SH locking script.
// The script is aa (OP_BLAKE2B), 20 (push 32), the 32-byte hash, 87 (OP_EQUAL).
// That hash is the payload of the covenant address.
// The stored script_hash column is a 20-byte prefix. It is not this hash.

import { ADDRESS_VERSION, decodeKaspaAddress } from './multiparty/kaspaAddress.js';

const P2SH_LOCK = /^aa20([0-9a-f]{64})87$/;

/** 32-byte hash from a standard locking script, or '' when the script is not that shape. */
export function lockHashFromScript(scriptHex) {
  const hex = String(scriptHex || '').trim().toLowerCase().replace(/^0x/, '');
  const match = P2SH_LOCK.exec(hex);
  return match ? match[1] : '';
}

/**
 * The hash the locking script and the address share.
 * A row with no standard locking script keeps the stored field.
 */
export function recordLockHash(covenant) {
  const fromScript = lockHashFromScript(covenant?.script_hex);
  if (fromScript) return fromScript;
  return String(covenant?.script_hash || '');
}

/**
 * 32-byte lock hash from a P2SH address, or '' when the address is not version 8.
 * The payload is a script hash. It is not a public key.
 */
export function lockHashFromAddress(address) {
  if (!address) return '';
  try {
    const decoded = decodeKaspaAddress(String(address));
    if (decoded.version !== ADDRESS_VERSION.SCRIPT_HASH || decoded.payload.length !== 32) return '';
    return Array.from(decoded.payload, (b) => b.toString(16).padStart(2, '0')).join('');
  } catch {
    return '';
  }
}

/**
 * True unless both hashes exist and differ.
 * A missing script hash or a missing holding address is not a mismatch.
 */
export function indexedLockOpensHolding(covenant, holdingAddress) {
  const indexed = lockHashFromScript(covenant?.script_hex);
  const holding = lockHashFromAddress(holdingAddress);
  if (!indexed || !holding) return true;
  return indexed === holding;
}
