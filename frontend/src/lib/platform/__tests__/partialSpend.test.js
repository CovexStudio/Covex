// Wallet stream G2: the small pure parts of a partly signed spend (ids, share codes, links).
// The full flows (escrow, M of N, council, two players) are in cosignEngine.test.js.
import { describe, it, expect } from 'vitest';
import { canonical, partialId, keyX, shareLink, decodeShare, encodeShare, NO_SIGNATURE, MAX_SHARE, fileName } from '../partialSpend.js';

describe('partialSpend basics', () => {
  it('canonical JSON sorts keys and drops undefined, so the id never depends on key order', () => {
    expect(canonical({ b: 1, a: [2, { d: undefined, c: 'x' }] })).toBe('{"a":[2,{"c":"x"}],"b":1}');
    expect(partialId(canonical({ a: 1, b: 2 }))).toBe(partialId(canonical({ b: 2, a: 1 })));
    expect(partialId('x')).toMatch(/^[0-9a-f]{64}$/);
    expect(partialId('x')).not.toBe(partialId('y'));
  });
  it('keyX takes the x-only part of a compressed ECDSA key and leaves Schnorr keys alone', () => {
    const x = 'ab'.repeat(32);
    expect(keyX(`02${x}`)).toBe(x);
    expect(keyX(x)).toBe(x);
    expect(keyX(null)).toBe('');
  });
  it('an unsigned M of N slot is a 64 byte zero placeholder', () => {
    expect(NO_SIGNATURE).toMatch(/^0{128}$/);
  });
  it('the link keeps the spend after the #, on the page origin, with no fixed host', () => {
    expect(shareLink('cvx1.abc', 'https://example.test/')).toBe('https://example.test/cosign#cvx1.abc');
    expect(shareLink('cvx0.abc', '')).toBe('/cosign#cvx0.abc');
    expect(fileName({ id: 'f'.repeat(64) })).toBe(`covex-spend-${'f'.repeat(12)}.json`);
  });
  it('refuses codes that are not Covex share codes, too long, or not a spend', async () => {
    await expect(decodeShare('hello')).rejects.toThrow('not a Covex share code');
    await expect(decodeShare(`cvx0.${'A'.repeat(MAX_SHARE + 1)}`)).rejects.toThrow('too long');
    const code = await encodeShare({ covex_partial: 1, id: '00', unsigned: '{}', sigs: {} });
    expect(code).toMatch(/^cvx[01]\./);
    await expect(decodeShare(`https://example.test/cosign#${code}`)).rejects.toThrow();
  });
});
