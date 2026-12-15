import { describe, expect, it } from 'vitest';
import { bakedFeeSompi, listedPayKeys } from './continuationSpend.js';

describe('baked continuation spends', () => {
  it('reads the fee the script baked in, and refuses a missing or wild one', () => {
    expect(bakedFeeSompi('keep:100000')).toBe(100000);
    expect(bakedFeeSompi('whitelist:10000')).toBe(10000);
    expect(bakedFeeSompi('keep:9999')).toBeNull();
    expect(bakedFeeSompi('keep:100000:1')).toBeNull();
    expect(bakedFeeSompi('timelock:1000')).toBeNull();
    expect(bakedFeeSompi('keep')).toBeNull();
  });

  it('lists only the 32-byte keys a pay-list script embeds', () => {
    const key = 'ab'.repeat(32);
    const script = `20${'11'.repeat(32)}ad24000020${key}ac00c387`;
    expect(listedPayKeys(script)).toEqual([key]);
    expect(listedPayKeys('20'.repeat(10))).toEqual([]);
  });
});
