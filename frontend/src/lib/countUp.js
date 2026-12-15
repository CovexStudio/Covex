// Pure math + band-locked formatting for the hero snapshot count-up.
// No React in here: everything is a plain function so the exact-landing and
// band-lock rules are unit-testable in isolation (lib/__tests__/countUp.test.js).
//
// The two rules this module exists to enforce:
//  1. EXACT LANDING. The last frame of an animation must show the exact source
//     value. `from + (to - from) * 1` is NOT exact in IEEE-754 when |from| is
//     far larger than |to| (catastrophic cancellation), so tweenTo returns `to`
//     by identity at p >= 1 instead of computing it.
//  2. BAND LOCK. The compaction band (M / K / plain) is chosen ONCE from the
//     final target, never from the animating value, so a sweep to 12.6M renders
//     "0.00M" -> "12.60M" with a stable shape instead of churning through
//     "812.44" -> "9,981.3" -> "12.4K" -> "12.60M".
// Thresholds delegate to lib/format.js semantics so the final frame is
// byte-identical to formatKas / formatCount output for the same value.

import { formatKas, formatCount } from './format.js';

// easeOutCubic, clamped: exact 0 at p <= 0 and exact 1 at p >= 1.
export function easeOutCubic(p) {
  if (p <= 0) return 0;
  if (p >= 1) return 1;
  return 1 - Math.pow(1 - p, 3);
}

// Linear interpolation with exact endpoints. The p >= 1 early return is the
// exact-landing rule: never `from + (to - from) * 1`.
export function tweenTo(from, to, p) {
  if (p >= 1) return to;
  if (p <= 0) return from;
  return from + (to - from) * p;
}

// Pick the KAS compaction band once, from the FINAL target. Thresholds match
// formatKas exactly (>= 1e6 -> M, >= 1e3 -> K) so the final rendered string is
// byte-identical to what formatKas would produce.
export function kasBand(target) {
  const n = Number(target);
  if (!Number.isFinite(n)) return 'plain';
  if (n >= 1_000_000_000) return 'B';
  if (n >= 1_000_000) return 'M';
  if (n >= 1_000) return 'K';
  return 'plain';
}

// Format a KAS amount in the GIVEN band, never re-choosing from the value.
// Same options contract as formatKas ({ unit, fallback }).
export function formatKasBanded(value, band, opts = {}) {
  const { unit = false, fallback = '0' } = opts;
  if (value == null) return fallback;
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  const suffix = unit ? ' KAS' : '';
  if (band === 'B') return `${(num / 1_000_000_000).toFixed(2)}B${suffix}`;
  if (band === 'M') return `${(num / 1_000_000).toFixed(2)}M${suffix}`;
  if (band === 'K') return `${(num / 1_000).toFixed(1)}K${suffix}`;
  // Plain band: delegate to the canonical formatter so the two can never drift.
  return formatKas(num, opts);
}

// Pick the count compaction band once, from the FINAL target. Thresholds match
// formatCount exactly (>= 1e6 -> M, >= 1e3 -> K). The thousands band token is
// uppercase K to match kasBand/formatKas, so the hero card's KAS figure and its
// count rows always carry the same suffix casing.
export function countBand(target) {
  const n = Number(target);
  if (!Number.isFinite(n)) return 'plain';
  if (n >= 1_000_000_000) return 'B';
  if (n >= 1_000_000) return 'M';
  if (n >= 1_000) return 'K';
  return 'plain';
}

// Format a count in the GIVEN band, never re-choosing from the value.
export function formatCountBanded(value, band) {
  if (value == null) return '0';
  const num = Number(value);
  if (!Number.isFinite(num)) return '0';
  if (band === 'B') return `${(num / 1_000_000_000).toFixed(1).replace(/\.0$/, '')}B`;
  if (band === 'M') return `${(num / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
  if (band === 'K') return `${(num / 1_000).toFixed(1).replace(/\.0$/, '')}K`;
  // Plain band: delegate to the canonical formatter so the two can never drift.
  return formatCount(num);
}
