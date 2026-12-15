#!/usr/bin/env node
// check-contrast.mjs - WCAG AA over every declared token pair, in BOTH themes.
//
// The point of grading this at the TOKEN layer rather than by sampling a rendered page is
// that it catches a bad value before it can ever paint, and it grades both themes with one
// run. A pair that fails here is a pair no component may be allowed to form.
//
// Refuses to pass when it cannot grade: an unparseable value or a pair naming a token that
// does not exist exits 2 rather than quietly grading fewer pairs than the table declares.
//
// Exit: 0 pass, 1 a real violation, 2 could not verify.
import { THEMES, CONTRAST_PAIRS } from './tokens.mjs';
import { contrast, toOklch, oklchToRgb } from './oklch.mjs';

const fail = [];
const cannot = [];
const rows = [];

if (!CONTRAST_PAIRS.length) cannot.push('CONTRAST_PAIRS is empty, so this gate would grade nothing');

for (const theme of Object.keys(THEMES)) {
  const set = THEMES[theme];
  for (const [fgTok, bgTok, min] of CONTRAST_PAIRS) {
    const fgVal = set[fgTok], bgVal = set[bgTok];
    if (fgVal == null || bgVal == null) {
      cannot.push(`${theme}: pair (${fgTok}, ${bgTok}) names a token that does not exist in this value set`);
      continue;
    }
    const fo = toOklch(fgVal), bo = toOklch(bgVal);
    if (!fo || !bo) { cannot.push(`${theme}: pair (${fgTok}, ${bgTok}) has an unparseable value`); continue; }
    const toHex = (o) => { const { r, g, b } = oklchToRgb(o); return `#${[r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('')}`; };
    const ratio = contrast(toHex(fo), toHex(bo));
    if (ratio == null) { cannot.push(`${theme}: pair (${fgTok}, ${bgTok}) could not be measured`); continue; }
    rows.push(`  ${theme.padEnd(5)} ${fgTok.padEnd(14)} on ${bgTok.padEnd(16)} ${ratio.toFixed(2)}:1 (min ${min})`);
    if (ratio < min) fail.push(`${theme}: ${fgTok} on ${bgTok} is ${ratio.toFixed(2)}:1, below the ${min}:1 minimum`);
  }
}

if (cannot.length) {
  console.error('CONTRAST: CANNOT VERIFY\n  ' + cannot.join('\n  '));
  process.exit(2);
}
if (fail.length) {
  console.error('CONTRAST: FAIL\n  ' + fail.join('\n  '));
  console.error('\nAll measured pairs:\n' + rows.join('\n'));
  process.exit(1);
}
console.log(`CONTRAST: OK (${rows.length} pairs graded across ${Object.keys(THEMES).length} themes, every one at or above its minimum)`);
console.log(rows.join('\n'));
