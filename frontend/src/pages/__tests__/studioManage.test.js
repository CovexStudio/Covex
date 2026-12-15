// CC-54: pure helpers of the creator's own events page.
import { describe, it, expect } from 'vitest';
import { kasToSompi, lockOf, argsFrom } from '../../lib/platform/manageHelpers.js';

const K = 'ab'.repeat(32);

describe('Studio manage helpers', () => {
  it('reads KAS amounts exactly', () => {
    expect(kasToSompi('1')).toBe(100000000n);
    expect(kasToSompi('0.49')).toBe(49000000n);
    expect(kasToSompi('2.12345678')).toBe(212345678n);
    expect(() => kasToSompi('1.123456789')).toThrow();
    expect(() => kasToSompi('-1')).toThrow();
  });
  it('locks an output to me, a key or a script', () => {
    expect(lockOf('me', K)).toBe(`20${K}ac`);
    expect(lockOf('', K)).toBe(`20${K}ac`);
    expect(lockOf('cd'.repeat(32), K)).toBe(`20${'cd'.repeat(32)}ac`);
    expect(lockOf(`aa20${'ef'.repeat(32)}87`, K)).toBe(`aa20${'ef'.repeat(32)}87`);
    expect(() => lockOf('kaspa:qxyz', K)).toThrow();
  });
  it('types entry arguments and leaves signatures to the wallet', () => {
    const entry = { params: [{ name: 'n', type: { kind: 'int' } }, { name: 's', type: { kind: 'sig' } }, { name: 'k', type: { kind: 'pubkey' } }] };
    expect(argsFrom(entry, { n: '7', k: `0x${K}` })).toEqual({ n: 7, k: K });
    expect(() => argsFrom(entry, { n: 'x', k: K })).toThrow();
  });
});
