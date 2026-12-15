#!/usr/bin/env node
// print-token-map.mjs - emit the token map as markdown, straight from tokens.mjs.
//
// CHANGES.md has to carry the final token map. Typing it out by hand would create a second
// copy that drifts from the one the gates read, and a drifted map is worse than none because a
// reader will trust it. This prints it instead, with the measured contrast beside each value,
// so the table in CHANGES.md is regenerable rather than transcribed.
import { THEMES, ROLE, THEME_INVARIANT, ACCENT_HUE, NEUTRAL_HUE, RADIUS, SHADOW, CONTRAST_PAIRS } from './tokens.mjs';
import { toOklch, oklchToRgb, contrast, hueDelta } from './oklch.mjs';

const hex = (v) => {
  const o = toOklch(v);
  const { r, g, b } = oklchToRgb(o);
  return `#${[r, g, b].map((n) => n.toString(16).padStart(2, '0')).join('')}`;
};

console.log('| Token | Role | Light (OKLCH) | Light sRGB | Dark (OKLCH) | Dark sRGB | Hue delta from anchor |');
console.log('|---|---|---|---|---|---|---|');
for (const token of Object.keys(THEMES.light)) {
  const l = THEMES.light[token], d = THEMES.dark[token];
  const role = ROLE[token];
  const anchor = role === 'accent' ? ACCENT_HUE : NEUTRAL_HUE;
  const lo = toOklch(l), doo = toOklch(d);
  const dl = lo.C < 0.004 ? 'n/a (grey)' : `${hueDelta(lo.H, anchor).toFixed(1)}`;
  const dd = doo.C < 0.004 ? 'n/a (grey)' : `${hueDelta(doo.H, anchor).toFixed(1)}`;
  const inv = THEME_INVARIANT.includes(token) ? ' **(theme-invariant)**' : '';
  console.log(`| \`${token}\`${inv} | ${role} | \`${l}\` | \`${hex(l)}\` | \`${d}\` | \`${hex(d)}\` | L ${dl} / D ${dd} |`);
}

console.log('\n**Measured contrast, both themes:**\n');
console.log('| Pair | Minimum | Light | Dark |');
console.log('|---|---|---|---|');
for (const [fg, bg, min] of CONTRAST_PAIRS) {
  const r = (t) => contrast(hex(THEMES[t][fg]), hex(THEMES[t][bg])).toFixed(2);
  console.log(`| \`${fg}\` on \`${bg}\` | ${min}:1 | ${r('light')}:1 | ${r('dark')}:1 |`);
}

console.log('\n**Radii (shared, not per theme):** ' + Object.entries(RADIUS).map(([k, v]) => `\`${k}\` ${v}`).join(', '));
console.log('\n**Elevation:** same four steps in both themes; light lifts with ambient shadow, dark with a top-edge highlight, because a shadow on a dark surface reads as nothing.\n');
console.log('| Step | Light | Dark |');
console.log('|---|---|---|');
for (const k of Object.keys(SHADOW.light)) {
  console.log(`| \`${k}\` | \`${SHADOW.light[k]}\` | \`${SHADOW.dark[k]}\` |`);
}
