// tokens.mjs - the semantic token schema and BOTH theme value sets, in OKLCH.
//
// THIS FILE IS THE SINGLE SOURCE OF COHESION. The two themes are two VALUE SETS of one
// schema, not two designs that happen to share a layout. Every gate in scripts/design reads
// this file, and phase 2 emits the CSS custom properties from it, so a value can never drift
// between what the gates grade and what the browser paints.
//
// WHAT THE AUDIT FOUND, and therefore what these values fix (numbers in CHANGES.md):
//   - The neutral ramps sat 177.5 degrees apart in hue: the dark surface #05050A is
//     oklch(0.118 0.014 284) - a blue-violet near-black - while the light surface #ecece4 is
//     oklch(0.941 0.011 107), a warm cream. Opposite sides of the wheel. That single fact is
//     why the two themes read as two products.
//   - The accent sat 7.7 degrees apart: #49EACB at 177 in dark, #0d9488 at 184.7 in light,
//     and 0.247 apart in lightness, so the "same" green was neither the same hue nor the
//     same weight.
//
// THE ANCHORS, and why these and not the ones the brief suggested:
//   - Accent hue 177, not the brief's 168. #49EACB IS the shipped brand mark: it is the
//     colour inside CovexLogo.jsx. Moving the accent to 168 would have re-hued the logo's
//     own green, and the owner has said the logo stays exactly as is. 177 keeps the brand
//     and still unifies the themes, because the light accent moves to meet it.
//   - Neutral hue 100, not the brief's 85. The shipped warm paper is already at 106.6, and
//     the brief itself calls the warm paper story the distinctive asset worth keeping. 100
//     is close enough to preserve it and sits inside the +/-10 band for every ramp step.
//
// NOTHING HERE IS APPLIED YET. Phase 1 defines and gates the values; phase 2 re-skins the
// components onto them. Defining a token that no component consumes changes no pixel, which
// is exactly the property that lets the owner approve the direction before anything moves.

/** The accent hue every green-role token in both themes locks to, within +/-6 degrees. */
export const ACCENT_HUE = 177;

/** The undertone every neutral-ramp token in both themes locks to, within +/-10 degrees. */
export const NEUTRAL_HUE = 100;

export const HUE_TOLERANCE = { accent: 6, neutral: 10 };

/**
 * Tokens whose value must be BYTE-IDENTICAL across the two themes.
 * The primary CTA is the stitch: the owner flips the theme and the button does not move.
 */
export const THEME_INVARIANT = ['accent', 'accent-ink'];

/** Which role each token plays, so the gates know which tolerance to apply. */
export const ROLE = {
  surface: 'neutral', 'surface-raised': 'neutral', 'surface-overlay': 'neutral',
  border: 'neutral', 'border-strong': 'neutral',
  ink: 'neutral', 'ink-muted': 'neutral', 'ink-subtle': 'neutral',
  accent: 'accent', 'accent-ink': 'neutral', 'accent-hover': 'accent',
  'accent-text': 'accent', 'focus-ring': 'accent',
  'backdrop-node': 'neutral', 'backdrop-edge': 'neutral',
};

/**
 * THE TWO VALUE SETS.
 *
 * accent and accent-ink are deliberately the same string in both maps: that identity is what
 * the hue-lock gate asserts, and it is the moment the two themes become one product.
 */
// accent is EXACTLY #49EACB, the colour inside CovexLogo.jsx, to four decimal places of its
// OKLCH conversion. That is not a coincidence and not a preference: reading the live site's
// computed styles showed the primary CTA already ships as rgb(73, 234, 203) with black text in
// BOTH themes, so the "flip the toggle and the button does not move" property this system is
// supposed to create ALREADY HOLDS in production. An earlier draft here put accent at L 0.7800,
// which would have made the shipped button visibly darker in both themes: a regression dressed
// up as a design system. The token now matches what ships. accent-ink at L 0.19 on it measures
// 12.23:1, so the invariance costs nothing in contrast.
//
// border-strong is NOT decorative: it is the visible boundary of the ghost button, which
// makes it a UI component boundary under WCAG 1.4.11 and therefore subject to 3:1. The first
// values written here (light 0.81, dark 0.40) measured 1.65:1 and 2.07:1 and the contrast gate
// rejected them on its first run. The lightnesses below are the first steps that clear 3:1
// against their own surface (3.08:1 and 3.20:1). Raising light or lowering dark re-breaks it.
export const THEMES = {
  light: {
    surface: 'oklch(0.9700 0.0100 100)',
    'surface-raised': 'oklch(0.9900 0.0060 100)',
    'surface-overlay': 'oklch(1.0000 0.0000 100)',
    border: 'oklch(0.8850 0.0110 100)',
    'border-strong': 'oklch(0.6350 0.0140 100)',
    ink: 'oklch(0.2200 0.0150 100)',
    'ink-muted': 'oklch(0.4350 0.0130 100)',
    'ink-subtle': 'oklch(0.5550 0.0110 100)',
    accent: 'oklch(0.8468 0.1389 177)',
    'accent-ink': 'oklch(0.1900 0.0140 100)',
    'accent-hover': 'oklch(0.8850 0.1330 177)',
    'accent-text': 'oklch(0.4750 0.0950 177)',
    'focus-ring': 'oklch(0.5600 0.1150 177)',
    'backdrop-node': 'oklch(0.9200 0.0110 100)',
    'backdrop-edge': 'oklch(0.9350 0.0090 100)',
  },
  dark: {
    surface: 'oklch(0.1700 0.0120 100)',
    'surface-raised': 'oklch(0.2100 0.0130 100)',
    'surface-overlay': 'oklch(0.2450 0.0140 100)',
    border: 'oklch(0.3100 0.0130 100)',
    'border-strong': 'oklch(0.5100 0.0140 100)',
    ink: 'oklch(0.9400 0.0060 100)',
    'ink-muted': 'oklch(0.7650 0.0090 100)',
    'ink-subtle': 'oklch(0.6350 0.0100 100)',
    accent: 'oklch(0.8468 0.1389 177)',
    'accent-ink': 'oklch(0.1900 0.0140 100)',
    'accent-hover': 'oklch(0.8850 0.1330 177)',
    'accent-text': 'oklch(0.8200 0.1150 177)',
    'focus-ring': 'oklch(0.8468 0.1389 177)',
    'backdrop-node': 'oklch(0.2300 0.0130 100)',
    'backdrop-edge': 'oklch(0.2050 0.0120 100)',
  },
};

/**
 * Pairs the contrast gate must grade, as [foreground, background, minimum ratio].
 * 4.5 for body text, 3.0 for large text and UI components, per WCAG AA.
 */
export const CONTRAST_PAIRS = [
  ['ink', 'surface', 4.5],
  ['ink', 'surface-raised', 4.5],
  ['ink-muted', 'surface', 4.5],
  ['ink-muted', 'surface-raised', 4.5],
  ['ink-subtle', 'surface', 3.0],
  ['accent-text', 'surface', 4.5],
  ['accent-text', 'surface-raised', 4.5],
  ['accent-ink', 'accent', 4.5],
  ['border-strong', 'surface', 3.0],
  ['focus-ring', 'surface', 3.0],
  ['focus-ring', 'surface-raised', 3.0],
];

/** Radii and shadows come from scales too, so no component invents one. */
export const RADIUS = {
  'radius-sm': '0.375rem', 'radius-md': '0.625rem', 'radius-lg': '0.875rem',
  'radius-xl': '1rem', 'radius-2xl': '1.25rem', 'radius-full': '9999px',
};

/**
 * One elevation system. Light lifts with ambient shadow; dark lifts with a top-edge
 * highlight, because a shadow on a dark surface reads as nothing. Same STEPS either way,
 * which is what makes a card recognisably the same card re-lit.
 */
export const SHADOW = {
  light: {
    'shadow-none': 'none',
    'shadow-sm': '0 1px 2px oklch(0.2200 0.0150 100 / 0.06)',
    'shadow-md': '0 2px 6px oklch(0.2200 0.0150 100 / 0.08), 0 1px 2px oklch(0.2200 0.0150 100 / 0.05)',
    'shadow-lg': '0 8px 24px -8px oklch(0.2200 0.0150 100 / 0.14), 0 2px 6px oklch(0.2200 0.0150 100 / 0.06)',
  },
  dark: {
    'shadow-none': 'none',
    'shadow-sm': 'inset 0 1px 0 oklch(0.9400 0.0060 100 / 0.05)',
    'shadow-md': 'inset 0 1px 0 oklch(0.9400 0.0060 100 / 0.07), 0 2px 8px oklch(0.1000 0.0100 100 / 0.40)',
    'shadow-lg': 'inset 0 1px 0 oklch(0.9400 0.0060 100 / 0.09), 0 10px 30px -10px oklch(0.1000 0.0100 100 / 0.55)',
  },
};

/** The node-graph backdrop must whisper at the SAME distance from the page in both themes. */
export const BACKDROP_DELTA_L = { min: 0.03, max: 0.07 };
