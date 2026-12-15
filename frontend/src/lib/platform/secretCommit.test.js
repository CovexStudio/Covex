import { describe, it, expect } from 'vitest';
import { makeSecret, secretBytes, commitOf, keepSecret, keptSecrets } from './secretCommit.js';

const mem = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v) }; };

describe('secret and commit', () => {
  it('makes a secret of n random bytes', () => {
    expect(makeSecret(32, (a) => a.fill(7))).toBe('07'.repeat(32));
    expect(makeSecret()).toMatch(/^[0-9a-f]{64}$/);
    expect(() => makeSecret(0)).toThrow();
  });
  it('commits with blake2b-256 and sha256', () => {
    expect(commitOf(new Uint8Array(0), 'blake2b')).toBe('0e5751c026e543b2e8ab2eb06099daa1d1e5df47778f7787faab45cdf12fe3a8');
    expect(commitOf(new TextEncoder().encode('abc'), 'sha256')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  });
  it('reads hex or text and refuses bad hex', () => {
    expect(Array.from(secretBytes('0x0aff'))).toEqual([10, 255]);
    expect(Array.from(secretBytes('hi', 'text'))).toEqual([104, 105]);
    expect(() => secretBytes('xyz')).toThrow(/not hex/);
  });
  it('keeps secrets in this browser by commit', () => {
    const s = mem();
    keepSecret({ secret: 'aa', commit: 'c1', alg: 'blake2b', label: 'seed' }, s);
    keepSecret({ secret: 'bb', commit: 'c1', alg: 'blake2b' }, s);
    expect(keptSecrets(s).map((r) => r.secret)).toEqual(['bb']);
  });
});
