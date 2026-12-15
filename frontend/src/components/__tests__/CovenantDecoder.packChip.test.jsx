import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { findPackCovenant, PACKS_ENABLED } from '../../lib/actions/packLoader.js';

// The pack chip (Atlas phase 5): the decoder's one consumer of the pack loader. These
// specs pin the honest defaults without a browser: the owner flag is off, so recognition
// finds nothing and no chip can render; and the chip's commitment comes only from the
// P2SH wrapper the page already holds, never from pack data.

describe('pack recognition in the decoder', () => {
  it('the owner flag is off by default, so no commitment resolves a pack', () => {
    expect(PACKS_ENABLED).toBe(false);
    expect(findPackCovenant('ab'.repeat(32))).toBeNull();
  });

  it('the decoder slices the commitment from the wrapper and renders the chip only on a hit', () => {
    const src = readFileSync(fileURLToPath(new URL('../CovenantDecoder.jsx', import.meta.url)), 'utf8');
    // The commitment is extracted from the aa20...87 wrapper, exactly 64 hex chars.
    expect(src).toContain("commitmentHex.slice(4, 68)");
    expect(src).toMatch(/aa20\[0-9a-f\]\{64\}87/);
    // The chip is gated on the pack hit; without one, no pack markup exists.
    expect(src).toContain('packHit && (');
    expect(src).toContain('data-testid="pack-chip"');
  });
});
