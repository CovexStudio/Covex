import { describe, expect, it, vi } from 'vitest';
import { sha256 } from '@noble/hashes/sha256';
import { ctorArgsFor, ctorParamsOf, matchLegacyVersion } from './legacySourceMatch.js';

const SRC = `pragma silverscript ^0.1.0;
// a comment with contract Fake(int nope)
contract PriceEvent(
    byte[32] koracle_pk,
    int threshold_e8,
    pubkey init_owner
) {
}`;
const shaOf = (t) => [...sha256(new TextEncoder().encode(t))].map((x) => x.toString(16).padStart(2, '0')).join('');
const row = { ctor_values: { koracle_pk: Array(32).fill(1), threshold_e8: 5000000, init_owner: 'ab'.repeat(32) } };
const legacy = { legacy: true, source_url: '/covenant-src/v/x.sil', source_sha256: shaOf(SRC) };
const current = { legacy: false, source_url: '/covenant-src/v/y.sil', source_sha256: 'y' };

describe('ctorParamsOf', () => {
  it('reads the contract header in order and ignores comments', () => {
    expect(ctorParamsOf(SRC)).toEqual([
      { type: 'byte[32]', name: 'koracle_pk' },
      { type: 'int', name: 'threshold_e8' },
      { type: 'pubkey', name: 'init_owner' },
    ]);
  });
});

describe('ctorArgsFor', () => {
  it('builds silverc args from named values, hex or arrays', () => {
    const a = ctorArgsFor(ctorParamsOf(SRC), row.ctor_values);
    expect(a.map((x) => x.kind)).toEqual(['bytes', 'int', 'bytes']);
    expect(a[0].value).toHaveLength(32);
    expect(a[2].value[0]).toBe(0xab);
  });
  it('returns null when a value is missing and reads JSON strings', () => {
    expect(ctorArgsFor(ctorParamsOf(SRC), { threshold_e8: 1 })).toBeNull();
    expect(ctorArgsFor(ctorParamsOf(SRC), JSON.stringify(row.ctor_values))).not.toBeNull();
  });
});

describe('matchLegacyVersion (legacy v8 source on the flagship price event and raffle)', () => {
  const deps = (over = {}) => ({
    row,
    versions: [current, legacy],
    fetchText: vi.fn(async () => SRC),
    compile: vi.fn(async () => 'AA20' + 'cd'.repeat(32) + '87'),
    genesisScripts: vi.fn(async () => ['aa20' + 'cd'.repeat(32) + '87']),
    ...over,
  });
  it('picks the legacy version whose compile gives the genesis lock', async () => {
    const d = deps();
    expect(await matchLegacyVersion(d)).toBe(legacy);
    expect(d.fetchText).toHaveBeenCalledTimes(1); // the current version is never tried
    expect(d.compile.mock.calls[0][1]).toHaveLength(3);
  });
  it('does not verify when the lock differs', async () => {
    expect(await matchLegacyVersion(deps({ genesisScripts: async () => ['aa20' + '00'.repeat(32) + '87'] }))).toBeNull();
  });
  it('does not verify when the fetched source is not the pinned one', async () => {
    const d = deps({ fetchText: async () => SRC + ' ' });
    expect(await matchLegacyVersion(d)).toBeNull();
    expect(d.compile).not.toHaveBeenCalled();
  });
  it('is null when a read fails or no legacy version exists', async () => {
    expect(await matchLegacyVersion(deps({ compile: async () => { throw new Error('down'); } }))).toBeNull();
    expect(await matchLegacyVersion(deps({ versions: [current] }))).toBeNull();
  });
});
