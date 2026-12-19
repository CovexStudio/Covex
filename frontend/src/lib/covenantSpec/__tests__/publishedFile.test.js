import { describe, it, expect, vi } from 'vitest';
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex } from '@noble/hashes/utils';
import { checkedListingSource, listingFor, publishedSourceFile } from '../publishedFile.js';

const source = '\ufeffcontract Simple() {}\r\n';
const hash = bytesToHex(sha256(new TextEncoder().encode(source)));
const path = '/covenant-src/v/' + hash + '.sil';
const one = { listing_id_hex: 'ab'.repeat(32), vault_hash_hex: 'bc'.repeat(32), kind: 'chess', source_sha256: hash };
const other = { listing_id_hex: '01'.repeat(32), vault_hash_hex: '02'.repeat(32), kind: 'chess:1' };
const listings = [one, other];

describe('public source identity', () => {
  it('preserves UTF-8 bytes including BOM and CRLF, and sends no credentials', async () => {
    const signal = new AbortController().signal;
    const fetch = vi.fn(async () => new Response(source));
    await expect(publishedSourceFile(path, hash, signal, fetch)).resolves.toBe(source);
    expect(fetch).toHaveBeenCalledWith(path, { signal, redirect: 'error', credentials: 'omit' });
  });
  it('checks both the committed path and every byte before rendering or exporting', async () => {
    const fetch = vi.fn(async () => new Response(source.slice(1)));
    await expect(publishedSourceFile(path, '11'.repeat(32), null, fetch)).rejects.toThrow('No recorded file');
    expect(fetch).not.toHaveBeenCalled();
    await expect(publishedSourceFile(path, hash, null, fetch)).rejects.toThrow('recorded hash');
    await expect(publishedSourceFile(path, hash, null, async () => new Response('', {status:404}))).rejects.toThrow('unavailable');
  });
  it('checks the exact listing, stored digest, successful verification and returned text', () => {
    const result = { ...one, success: true, verified: true, source };
    expect(checkedListingSource(one, result)).toEqual(result);
    for (const diff of [{source:source.trim()}, {source_sha256:other.vault_hash_hex}, {verified:false},
      {success:false}, {listing_id_hex:other.listing_id_hex}]) {
      expect(() => checkedListingSource(one, {...result, ...diff})).toThrow();
    }
  });
  it('uses the link to select a site and the recorded references to identify a coin', () => {
    const q = other.listing_id_hex;
    expect(listingFor(null, 'chess', q, listings)).toEqual(other);
    expect(listingFor(null, 'raffle', q, listings)).toBeNull();
    expect(listingFor({event_listing_id:one.listing_id_hex}, 'chess', q, listings)).toEqual(one);
    expect(listingFor({state:{fee_vault:one.vault_hash_hex}}, 'chess', q, listings)).toEqual(one);
    expect(listingFor({state:{fee_vault:one.vault_hash_hex,related:q}}, 'chess', q, listings)).toBeNull();
    expect(listingFor({event_listing_id:one.listing_id_hex,listing_id_hex:q}, 'chess', q, listings)).toBeNull();
    expect(listingFor({}, 'chess', q, listings)).toBeNull();
  });
});
