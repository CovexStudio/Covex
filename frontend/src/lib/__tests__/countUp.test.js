import { describe, it, expect } from 'vitest';
import { easeOutCubic, tweenTo, kasBand, formatKasBanded, countBand, formatCountBanded } from '../countUp.js';
import { formatKas, formatCount } from '../format.js';

// Gate A: the animation never leaves a rounding error on screen.
describe('tweenTo exact landing (Gate A)', () => {
  // Each pair was checked with node: `from + (to - from) * 1` does NOT equal `to`.
  // Keep the comment - it is the only thing stopping someone "tidying" these into
  // round numbers and silently re-vacuuming this gate.
  const CANCELLING = [
    [12_600_000.07, 0.1],                        // naive -> 0.09999999962747097
    [1_000_000_000.1, 1e-9],                     // naive -> 0
    [37675748566.69036, 92640989.73366459],      // naive -> 92640989.73366547
    [9460605502.597788, 922381437.2918389],      // naive -> 922381437.2918386
  ];

  it('lands exactly on catastrophic-cancellation pairs (and the gate itself is non-vacuous)', () => {
    for (const [from, to] of CANCELLING) {
      // the naive form really is wrong here: this asserts the gate is NOT vacuous
      expect(Object.is(from + (to - from) * 1, to)).toBe(false);
      // and the implementation must still land exactly
      expect(Object.is(tweenTo(from, to, 1), to)).toBe(true);
      expect(Object.is(tweenTo(from, to, 1.5), to)).toBe(true);
    }
  });

  it('lands exactly on ordinary pairs too (regression, not non-vacuity)', () => {
    for (const [from, to] of [[0, 12_600_000.07], [0, 0], [-5, 7.5], [15_234, 15_233]]) {
      expect(Object.is(tweenTo(from, to, 1), to)).toBe(true);
    }
  });

  it('a simulated frame loop over fixed timestamps emits the exact target last', () => {
    const [from, to] = CANCELLING[0];
    const duration = 550;
    const t0 = 1000;
    const timestamps = [];
    for (let ts = t0; ts < t0 + duration; ts += 16) timestamps.push(ts);
    timestamps.push(t0 + duration + 1); // the frame after the sweep ends
    let last = NaN;
    for (const ts of timestamps) {
      last = tweenTo(from, to, easeOutCubic((ts - t0) / duration));
    }
    expect(Object.is(last, to)).toBe(true);
  });

  it('easeOutCubic is clamped and exact at the endpoints', () => {
    expect(easeOutCubic(0)).toBe(0);
    expect(easeOutCubic(1)).toBe(1);
    expect(easeOutCubic(1.5)).toBe(1);
    expect(easeOutCubic(-0.5)).toBe(0);
    expect(easeOutCubic(0.5)).toBeCloseTo(0.875, 10);
  });
});

// Gate B: the format band never changes mid-animation.
describe('band-locked formatting (Gate B)', () => {
  it('every frame of a sweep to 12.6M stays in the M band with stable width', () => {
    const band = kasBand(12_600_000);
    const frames = Array.from({ length: 100 }, (_, i) => formatKasBanded(12_600_000 * (i / 99), band, { unit: true }));
    expect(frames.every((s) => s.endsWith('M KAS'))).toBe(true);       // one band, start to finish
    const widths = new Set(frames.map((s) => s.length));
    expect(Math.max(...widths) - Math.min(...widths)).toBeLessThanOrEqual(1);  // no glyph churn
    expect(frames.at(-1)).toBe(formatKas(12_600_000, { unit: true })); // final string byte-identical to today's
  });

  it('the K band is locked the same way', () => {
    const band = kasBand(15_234);
    expect(band).toBe('K');
    const frames = Array.from({ length: 50 }, (_, i) => formatKasBanded(15_234 * (i / 49), band, { unit: true }));
    expect(frames.every((s) => s.endsWith('K KAS'))).toBe(true);
    expect(frames.at(-1)).toBe(formatKas(15_234, { unit: true }));
  });

  it('final count strings are byte-identical to formatCount', () => {
    for (const n of [15234, 1234, 7, 0, 999, 1_000_000]) {
      expect(formatCountBanded(n, countBand(n))).toBe(formatCount(n));
    }
    // the Gate E fixtures, pinned. Uppercase K: counts and KAS figures on the
    // same card must agree on the thousands-suffix casing.
    expect(formatCountBanded(15234, countBand(15234))).toBe('15.2K');
    expect(formatCountBanded(1234, countBand(1234))).toBe('1.2K');
  });

  it('final kas strings are byte-identical to formatKas across bands', () => {
    for (const n of [12_600_000, 15_234, 812.44, 0]) {
      expect(formatKasBanded(n, kasBand(n), { unit: true })).toBe(formatKas(n, { unit: true }));
      expect(formatKasBanded(n, kasBand(n))).toBe(formatKas(n));
    }
  });

  it('the band argument wins even when the value sits in another magnitude', () => {
    expect(formatKasBanded(0, 'M', { unit: true })).toBe('0.00M KAS');
    expect(formatKasBanded(999, 'M')).toBe('0.00M');
    expect(formatKasBanded(2_000_000, 'K')).toBe('2000.0K');
  });
});
