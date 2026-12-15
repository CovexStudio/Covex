import { describe, it, expect } from 'vitest';
import { formatKas, formatCount } from '../format.js';
import { kasBand, formatKasBanded, countBand, formatCountBanded } from '../countUp.js';

// The billions band.
//
// The mainnet deploy-time total is about 1.25e9 KAS. It rendered as "1245.86M", which is a figure
// the reader has to divide by a thousand in their head before they know what they are looking at.
// A hero number nobody can place at a glance is not doing its job.
//
// The load-bearing part is not the band itself, it is that FOUR functions in TWO files have to
// agree. countUp.js exists so an animated counter picks its band once from the final target and
// never re-chooses mid-animation, and both of its own comments say its thresholds "match formatKas
// exactly" and that the plain band delegates "so the two can never drift". A band added to one
// file and not the other is exactly that drift: the counter would tick up in millions and then
// land on a billions string.

describe('the billions band', () => {
  it('renders the real mainnet total at a scale a reader can place', () => {
    // The live figure at the time this was written.
    expect(formatKas(1_245_860_000)).toBe('1.25B');
    expect(formatKas(1_245_860_000, { unit: true })).toBe('1.25B KAS');
  });

  it('switches bands exactly at a billion, not near it', () => {
    expect(formatKas(999_999_999)).toBe('1000.00M'); // still millions
    expect(formatKas(1_000_000_000)).toBe('1.00B'); // the boundary itself
    expect(kasBand(999_999_999)).toBe('M');
    expect(kasBand(1_000_000_000)).toBe('B');
    expect(countBand(999_999_999)).toBe('M');
    expect(countBand(1_000_000_000)).toBe('B');
  });

  it('leaves every smaller band untouched', () => {
    expect(formatKas(1_500_000)).toBe('1.50M');
    expect(formatKas(1_500)).toBe('1.5K');
    expect(formatKas(999)).toBe('999');
    expect(formatCount(1_500_000)).toBe('1.5M');
    expect(formatCount(78_668)).toBe('78.7K');
  });

  // THE DRIFT GUARD. This is the assertion that matters: the banded formatter and the canonical
  // one must produce the identical string for the same value, at every scale, or an animated
  // counter and a static label disagree about one number.
  it('the banded formatter never disagrees with the canonical one', () => {
    const values = [
      0, 1, 999, 1_000, 1_500, 999_999, 1_000_000, 1_500_000, 999_999_999, 1_000_000_000,
      1_245_860_000, 7_073_901.99, 132_958_932.33, 5_000_000_000,
    ];
    for (const v of values) {
      expect(formatKasBanded(v, kasBand(v)), `kas ${v}`).toBe(formatKas(v));
      expect(formatCountBanded(v, countBand(v)), `count ${v}`).toBe(formatCount(v));
    }
  });

  it('survives the values that are not numbers', () => {
    expect(formatKas(null)).toBe('0');
    expect(formatKas(Number.NaN)).toBe('0');
    expect(formatKas(null, { fallback: 'N/A' })).toBe('N/A');
    expect(kasBand(Number.NaN)).toBe('plain');
    // Infinity is NOT a billions figure: the band guards on Number.isFinite first, so a
    // non-finite value falls to 'plain' and formatKas returns the fallback rather than
    // rendering "InfinityB". Asserted because the obvious guess is wrong.
    expect(kasBand(Number.POSITIVE_INFINITY)).toBe('plain');
    expect(formatKasBanded(Number.POSITIVE_INFINITY, 'B')).toBe('0');
  });
});
