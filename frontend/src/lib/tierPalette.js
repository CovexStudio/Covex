// tierPalette.js - single source of truth for Covex paid-tier (COMMERCIAL) identity.
//
// Tier identity is the visual proof of a paying customer's purchase. Drift between
// pages (BUILDER blue here, sky there; PRO gold on Pricing but one flat amber on
// Treasury) devalues that purchase, so every page imports from here. Explorer,
// Pricing, Treasury and the covenant page all read this module and nothing else.
//
// THE COLLISION RULE THAT SETS THESE HUES
// The enforcement palette (lib/enforcement-palette.js) is load-bearing honesty: its
// three hues are emerald (on-chain), amber (resolver-attested) and slate (metadata).
// A commercial chip painted in one of those hues sits millimetres
// from a trust chip and a reader cannot tell which pill is the honesty signal. When
// the two systems collide the COMMERCIAL colour moves, never the trust colour.
//
// So the commercial hues are chosen from what the honesty palette does not own:
//   BUILDER = blue      #3B82F6   (blue is unused by enforcement)
//   PRO     = rose      #F43F5E   (was Kaspa gold, which is the same hue as the
//                                  resolver-attested amber: an unfixable collision)
//   MAX     = fuchsia   #D946EF   (was purple, which read as an honesty violet the
//                                  enforcement palette carried until 2026-09-07)
//   FREE    = neutral   #6B7280   (see below)
//
// FREE IS NOT A TIER HUE. It is the absence of a purchase: no surface renders a FREE
// tier chip, and the neutral it carries is only used for chart series and the
// unpaid Pricing card edge. It deliberately shares the neutral register with the
// metadata badge because in BOTH systems neutral means "nothing here", which cannot
// mislead anyone. The paid tiers are the ones the invariant test polices.
//
// Icons live alongside colours so tier glyphs stay consistent too, and the glyph plus
// the tier word (never the hue alone) is what tells a reader which tier this is.
//
// No em dashes anywhere in this module by design.

import { Eye, Terminal, Star, Crown } from './icons.js';

export const TIER_PALETTE = {
  FREE:    { color: '#6B7280', icon: Eye,      label: 'FREE',    hue: 'neutral' },
  BUILDER: { color: '#3B82F6', icon: Terminal, label: 'BUILDER', hue: 'blue'    },
  PRO:     { color: '#F43F5E', icon: Star,     label: 'PRO',     hue: 'rose'    },
  MAX:     { color: '#D946EF', icon: Crown,    label: 'MAX',     hue: 'fuchsia' },
};

/** The tiers a customer can actually buy. These are the ones that render a chip
 *  beside an enforcement badge, so these are the ones whose hue must never land in
 *  the enforcement palette. Pinned by lib/__tests__/enforcementVocabulary.test.js. */
export const PAID_TIERS = ['BUILDER', 'PRO', 'MAX'];

/** Tailwind chip classes per tier, with explicit light: overrides so a tier chip
 *  keeps its identity and its contrast in BOTH themes. Every surface that draws a
 *  tier chip imports these instead of writing its own class string, which is what
 *  stopped Treasury painting all four tiers one amber and the covenant page
 *  painting BUILDER sky. Class strings stay literal so the Tailwind JIT emits them. */
export const TIER_CHIP = {
  FREE:    'bg-white/[0.05] text-gray-300 border-white/10 light:bg-slate-100 light:text-slate-600 light:border-slate-300',
  BUILDER: 'bg-blue-500/10 text-blue-300 border-blue-500/30 light:bg-blue-50 light:text-blue-700 light:border-blue-600/50',
  PRO:     'bg-rose-500/10 text-rose-300 border-rose-500/30 light:bg-rose-50 light:text-rose-700 light:border-rose-600/50',
  MAX:     'bg-fuchsia-500/10 text-fuchsia-300 border-fuchsia-500/30 light:bg-fuchsia-50 light:text-fuchsia-700 light:border-fuchsia-600/50',
};

/** Text-only tier colour (row labels, price units). The .tier-text-* classes in
 *  index.css carry the same hues with AA-safe light-mode values. */
export const TIER_TEXT_CLASS = {
  FREE:    'text-gray-400 light:text-slate-600',
  BUILDER: 'text-blue-400 light:text-blue-700',
  PRO:     'text-rose-400 light:text-rose-700',
  MAX:     'text-fuchsia-400 light:text-fuchsia-700',
};

/** THE TIER MARK. A tier is a real, paid distinction, so it stays legible; it is a WORD
 *  in the tier hue, and nothing else.
 *
 *  WHAT THIS REPLACED, AND WHY IT IS NOT COMING BACK
 *  This module used to export TIER_CARD: a per-tier saturated gradient, a coloured card
 *  border and a glow class, painted across the whole covenant card. On white those washes
 *  (fuchsia, rose, blue) covered the top third of every paid card and sat millimetres from
 *  the enforcement palette, which is the one colour system in the product that MEANS
 *  something. Two colour systems competing on one card is how a premium index reads as a
 *  skin. The contract's rule is that at most two hues appear on a card and one of them must
 *  be the enforcement hue, so the commercial half gives up its chrome and keeps its word.
 *  The enforcement palette was not touched: when the two collide the COMMERCIAL side moves.
 *
 *  Light uses the -700 ramp and dark the -400 ramp, both AA on their own background
 *  (fuchsia-700 #a21caf 6.4:1, rose-700 #be123c 6.4:1, blue-700 #1d4ed8 7.0:1 on white).
 *  FREE renders no mark at all: the absence of a purchase is not a badge. */
export const TIER_MARK = {
  FREE:    '',
  BUILDER: 'text-blue-400 light:text-blue-700',
  PRO:     'text-rose-400 light:text-rose-700',
  MAX:     'text-fuchsia-400 light:text-fuchsia-700',
};

// Convenience accessor that normalises a server-supplied tier string and
// falls back to FREE on anything unknown.
export function tierFor(rawTier) {
  const key = (rawTier || 'FREE').toUpperCase();
  return TIER_PALETTE[key] || TIER_PALETTE.FREE;
}

/** Normalise any server tier string to a key this module defines. */
export function tierKeyFor(rawTier) {
  const key = String(rawTier || 'FREE').toUpperCase();
  return TIER_PALETTE[key] ? key : 'FREE';
}

export const tierChipFor = (t) => TIER_CHIP[tierKeyFor(t)];
export const tierTextClassFor = (t) => TIER_TEXT_CLASS[tierKeyFor(t)];
export const tierMarkFor = (t) => TIER_MARK[tierKeyFor(t)];

// Direct color map - the most common consumer pattern (Stats charts,
// PremiumBuilder accent, Pricing card edge).
export const TIER_COLOR = Object.fromEntries(
  Object.entries(TIER_PALETTE).map(([k, v]) => [k, v.color])
);

// Direct icon map.
export const TIER_ICON = Object.fromEntries(
  Object.entries(TIER_PALETTE).map(([k, v]) => [k, v.icon])
);

// Direct hue-family map, the shape the collision invariant is asserted against.
export const TIER_HUE = Object.fromEntries(
  Object.entries(TIER_PALETTE).map(([k, v]) => [k, v.hue])
);
