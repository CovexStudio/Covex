import { describe, expect, it, vi } from 'vitest';
import { sha256 } from '@noble/hashes/sha256';
import { ctorArgsFor, ctorParamsOf, matchLegacyVersion, registryBuildIssue } from './legacySourceMatch.js';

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
const historicalPin = '19'.repeat(32);
const legacy = { legacy: true, verified: true, per_instance: true,
  pin_template_hash: historicalPin, compiled_template_hash: historicalPin,
  checks: [{ ok: true, want: shaOf(SRC), got: shaOf(SRC) }, { ok: true, want: historicalPin, got: historicalPin }], source_url: '/covenant-src/v/' + shaOf(SRC) + '.sil', source_sha256: shaOf(SRC) };
const current = { legacy: false, source_url: '/covenant-src/v/y.sil', source_sha256: 'y' };

describe('registry evidence independent of a version label', () => {
  it.each([
    { verified: true },
    { verified: true, legacy: true, source_sha256: shaOf(SRC) },
    { ...legacy, source_sha256: undefined },
    { ...legacy, source_url: '/unrelated.sil' },
    { ...legacy, checks: undefined, per_instance: undefined },
    { ...legacy, checks: [{ ok: true }] },
    { ...legacy, legacy: undefined, pin_template_hash: undefined },
    { ...legacy, legacy: undefined, checks: [], pin_template_hash: undefined },
    { ...legacy, legacy: undefined, compiled_template_hash: undefined },
    { ...legacy, legacy: false, per_instance: undefined, pin_template_hash: null, compiled_template_hash: null },
    { ...legacy, legacy: 'true' },
    { ...legacy, per_instance: 'yes' },
    { ...legacy, checks: [{ ok: true, want: 'be'.repeat(32), got: 'be'.repeat(32) }, { ok: true, got: '51 bytes' }] },
  ])('refuses missing, contradictory or insufficient archive evidence %#', record => {
    expect(registryBuildIssue(record)).toBeTruthy();
  });
  it('recognizes the previous non-instance pin and independently matched script formats', () => {
    const earlier = { ...legacy, per_instance: undefined, pin_template_hash: undefined, template_hash: historicalPin };
    expect(registryBuildIssue(earlier)).toBe('');
    expect(registryBuildIssue({ ...legacy, legacy: undefined })).toBe('');
    expect(registryBuildIssue({ ...legacy, legacy: undefined, pin_template_hash: undefined, pin_redeem_hex: '0151',
      checks: [legacy.checks[0], { check: 'recompiled script equals the registry script byte for byte', ok: true, got: '2 bytes' }] })).toBe('');
  });
});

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
  const sourceOnly = {
    legacy: true, per_instance: true, verified: false, checks: [],
    source_url: legacy.source_url, source_sha256: shaOf(SRC), bytes: new TextEncoder().encode(SRC).length,
  };
  it('can match an individual source-only event without attesting its registry build', async () => {
    const d = deps({ versions: [sourceOnly], allowIndependent: true });
    expect(await matchLegacyVersion(d)).toBe(sourceOnly);
    expect(d.compile).toHaveBeenCalledTimes(1);
    expect(d.genesisScripts).toHaveBeenCalledTimes(1);
    expect(registryBuildIssue(sourceOnly)).toBe('unverified');
    expect(await matchLegacyVersion(deps({ versions: [sourceOnly] }))).toBeNull();
  });
  it.each([
    { verified: true }, { verified: undefined }, { verified: 'false' }, { legacy: false },
    { per_instance: 'true' }, { checks: undefined }, { checks: [{ ok: false }] },
    { checks: [{ ok: true }] }, { template_hash: historicalPin }, { pin_template_hash: null },
    { pin_redeem_hex: '51' }, { compiled_template_hash: historicalPin }, { raw_template_hash: historicalPin },
    { pin_template_hash: historicalPin, compiled_template_hash: 'aa'.repeat(32) },
    { source_url: '/unrelated.sil' },
  ])('does not use an independent rebuild to override an archive claim %#', async change => {
    const d = deps({ versions: [{ ...sourceOnly, ...change }], allowIndependent: true, includeCurrent: true });
    expect(await matchLegacyVersion(d)).toBeNull();
    expect(d.fetchText).not.toHaveBeenCalled();
    expect(d.compile).not.toHaveBeenCalled();
  });
  it('keeps individual proof bound to the exact recorded generation, source and output', async () => {
    const run = extra => matchLegacyVersion(deps({ versions: [sourceOnly], allowIndependent: true, ...extra }));
    expect(await run({ row: { ...row, legacy: false } })).toBeNull();
    expect(await run({ versions: [{ ...sourceOnly, bytes: sourceOnly.bytes + 1 }] })).toBeNull();
    expect(await run({ fetchText: async () => SRC + ' ' })).toBeNull();
    expect(await run({ genesisScripts: async () => ['aa20' + 'cd'.repeat(32) + '87', '51'] })).toBeNull();
    expect(await run({ versions: [sourceOnly, { ...legacy, verified: false }] })).toBeNull();
  });
  it('picks the legacy version whose compile gives the genesis lock', async () => {
    const d = deps();
    expect(await matchLegacyVersion(d)).toBe(legacy);
    expect(d.fetchText).toHaveBeenCalledTimes(1); // the current version is never tried
    expect(d.compile.mock.calls[0][1]).toHaveLength(3);
  });
  it.each([
    ['failed historical rebuild', { verified: false, compiled_template_hash: 'aa'.repeat(32), checks: [{ ok: false }] }],
    ['explicit refusal', { verified: false }],
    ['missing verdict', { verified: undefined }],
    ['non-boolean verdict', { verified: 'true' }],
    ['mismatched hash despite a green flag', { compiled_template_hash: 'bb'.repeat(32) }],
    ['missing pin', { pin_template_hash: null }],
    ['failed recorded check', { checks: [{ ok: false }] }],
    ['malformed recorded check', { checks: [{ ok: 'true' }] }],
    ['conflicting recorded digests', { checks: [{ ok: true, want: historicalPin, got: '6a'.repeat(32) }] }],
  ])('does not let even a coincidentally matching output override %s', async (_label, change) => {
    const d = deps({ versions: [{ ...legacy, ...change }] });
    expect(await matchLegacyVersion(d)).toBeNull();
    expect(d.fetchText).not.toHaveBeenCalled();
    expect(d.compile).not.toHaveBeenCalled();
  });
  it('never substitutes current code for a historical instance with a failed build', async () => {
    const d = deps({ row: { ...row, legacy: true }, includeCurrent: true,
      versions: [{ ...legacy, legacy: false }, { ...legacy, verified: false }] });
    expect(await matchLegacyVersion(d)).toBeNull();
    expect(d.compile).not.toHaveBeenCalled();
  });
  it('compares the effective build to the pin after a compiler transformation', async () => {
    const transformed = { ...legacy, raw_template_hash: '04'.repeat(32) };
    expect(await matchLegacyVersion(deps({ versions: [transformed] }))).toBe(transformed);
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
