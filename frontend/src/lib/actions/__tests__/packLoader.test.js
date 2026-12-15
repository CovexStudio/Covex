import { describe, it, expect } from 'vitest';
import { PACKS_ENABLED, loadPacks, findPackCovenant } from '../packLoader.js';

// Phase 5b: the pack loader is OFF by default - the owner's standing policy pinned as a
// test. Until VITE_COVEX_PACKS_ENABLED=1 is set at build time (an owner act), no pack
// loads, no pack covenant resolves, and no surface can render pack content.

describe('packLoader - owner flag off by default', () => {
  it('the flag defaults off in every test and production build', () => {
    expect(PACKS_ENABLED).toBe(false);
  });

  it('loads nothing while the flag is off', () => {
    expect(loadPacks()).toEqual([]);
  });

  it('finds no pack covenant while the flag is off', () => {
    expect(findPackCovenant('ab'.repeat(32))).toBeNull();
  });
});
