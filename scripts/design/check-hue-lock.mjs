#!/usr/bin/env node
// check-hue-lock.mjs - the cohesion gate.
//
// Asserts three things about scripts/design/tokens.mjs, which is the only place theme values
// live:
//   1. every accent-role token in BOTH value sets sits within +/-6 degrees of ACCENT_HUE;
//   2. every neutral-role token in BOTH value sets sits within +/-10 degrees of NEUTRAL_HUE;
//   3. the theme-invariant tokens (the primary CTA fill and its ink) are BYTE-IDENTICAL
//      across the two sets - not merely close, identical, because that identity is the thing
//      a reader perceives when they flip the toggle and the button does not move.
//
// It also refuses to pass when it cannot grade: a missing schema, an unparseable value, or a
// token present in one theme and absent from the other exits 2, never 0. A gate that grades
// nothing must not look like a gate that found nothing wrong (AGENTS.md rule 7).
//
// Exit: 0 pass, 1 a real violation, 2 could not verify.
import { THEMES, ACCENT_HUE, NEUTRAL_HUE, HUE_TOLERANCE, ROLE, THEME_INVARIANT } from './tokens.mjs';
import { toOklch, hueDelta, fmt } from './oklch.mjs';

const fail = [];
const cannot = [];

const names = Object.keys(THEMES);
if (names.length !== 2) cannot.push(`expected exactly two value sets, found ${names.length}`);

// Every token must exist in both themes, or the comparison is vacuous.
const [a, b] = names;
if (a && b) {
  for (const k of Object.keys(THEMES[a])) if (!(k in THEMES[b])) cannot.push(`token "${k}" exists in ${a} but not ${b}`);
  for (const k of Object.keys(THEMES[b])) if (!(k in THEMES[a])) cannot.push(`token "${k}" exists in ${b} but not ${a}`);
}

for (const theme of names) {
  for (const [token, value] of Object.entries(THEMES[theme])) {
    const role = ROLE[token];
    if (!role) { cannot.push(`token "${token}" has no ROLE entry, so no tolerance applies to it`); continue; }
    const o = toOklch(value);
    if (!o) { cannot.push(`token "${theme}.${token}" value is unparseable: ${value}`); continue; }
    // A near-grey carries no meaningful hue, so hue-locking it would be noise. The chroma
    // floor is deliberately low: these ramps are meant to be barely tinted, not neutral.
    if (o.C < 0.004) continue;
    const anchor = role === 'accent' ? ACCENT_HUE : NEUTRAL_HUE;
    const tol = role === 'accent' ? HUE_TOLERANCE.accent : HUE_TOLERANCE.neutral;
    const d = hueDelta(o.H, anchor);
    if (d > tol) {
      fail.push(`${theme}.${token} ${fmt(o)} is ${d.toFixed(1)}deg from the ${role} anchor ${anchor} (budget ${tol})`);
    }
  }
}

for (const token of THEME_INVARIANT) {
  const vals = names.map((t) => THEMES[t]?.[token]);
  if (vals.some((v) => v == null)) { cannot.push(`theme-invariant token "${token}" is missing from a value set`); continue; }
  if (new Set(vals).size !== 1) {
    fail.push(`theme-invariant token "${token}" differs across themes: ${names.map((t, i) => `${t}=${vals[i]}`).join(' vs ')}`);
  }
}

if (cannot.length) {
  console.error('HUE-LOCK: CANNOT VERIFY\n  ' + cannot.join('\n  '));
  process.exit(2);
}
if (fail.length) {
  console.error('HUE-LOCK: FAIL\n  ' + fail.join('\n  '));
  process.exit(1);
}
const counted = names.reduce((n, t) => n + Object.keys(THEMES[t]).length, 0);
console.log(`HUE-LOCK: OK (${counted} token values across ${names.length} themes; accent locked to ${ACCENT_HUE} +/-${HUE_TOLERANCE.accent}, neutral to ${NEUTRAL_HUE} +/-${HUE_TOLERANCE.neutral}; ${THEME_INVARIANT.length} theme-invariant token(s) identical)`);
