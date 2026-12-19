import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex } from '@noble/hashes/utils';

const DIGEST = /^[0-9a-f]{64}$/;
export function checkSource(text, hash) {
  if (!text || typeof text !== 'string' || !DIGEST.test(hash)
      || bytesToHex(sha256(new TextEncoder().encode(text))) !== hash) {
    throw new Error('Published source differs from the recorded hash.');
  }
  return text;
}

// The filename, manifest and exact bytes must agree. Keep a UTF-8 BOM if the
// publisher included it. Response.text() would silently remove those bytes.
export async function publishedSourceFile(url, hash, signal, request = fetch) {
  if (!DIGEST.test(hash) || url !== '/covenant-src/v/' + hash + '.sil') {
    throw new Error('No recorded file for this version.');
  }
  const response = await request(url, { signal, redirect: 'error', credentials: 'omit' });
  if (!response.ok) throw new Error('Source unavailable. Try again.');
  const bytes = await response.arrayBuffer();
  const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  return checkSource(text, hash);
}

export function checkedListingSource(listing, result) {
  if (!DIGEST.test(listing?.listing_id_hex) || listing.listing_id_hex !== result?.listing_id_hex
      || result.success !== true || result.verified !== true
      || (listing.source_sha256 && result.source_sha256 !== listing.source_sha256)) {
    throw new Error('No matching source record for this listing.');
  }
  checkSource(result.source, result.source_sha256);
  return result;
}

// A share link is a way to select an event page. It cannot change the event
// identity of an existing coin. Give recorded listing references precedence.
export function listingFor(row, siteKind, requested, listings) {
  if (!Array.isArray(listings)) return null;
  const compatible = listings.filter((item) => item && DIGEST.test(item.listing_id_hex)
    && (!siteKind || !item.kind || item.kind === siteKind || item.kind.startsWith(siteKind + ':')
       || (siteKind.startsWith('chess:') && item.kind === 'chess')));
  const id = (v) => String(v ?? '').toLowerCase();
  if (!row) return compatible.find((v) => v.listing_id_hex === id(requested)) || null;
  const direct = new Set([row.listing_id_hex, row.event_listing_id,
    row.ctor_values?.listing_id, row.ctor_values?.listing_id_hex].map(id).filter((v) => DIGEST.test(v)));
  const references = new Set([...Object.values(row.ctor_values || {}), ...Object.values(row.state || {}),
    row.event_vault_hash_hex, row.fee_vault_hash_hex, row.vault_hash_hex].map(id).filter((v) => DIGEST.test(v)));
  const matches = compatible.filter((v) => direct.size
    ? direct.size === 1 && direct.has(v.listing_id_hex)
    : references.has(v.listing_id_hex) || references.has(v.vault_hash_hex));
  return matches.length === 1 ? matches[0] : null;
}
