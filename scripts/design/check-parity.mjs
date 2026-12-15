#!/usr/bin/env node
// check-parity.mjs - the two themes must differ in COLOUR ONLY.
//
// THE RULE. Light and dark are one design re-lit, not two designs. Flip the toggle and the
// lights change; nothing moves. So for every (selector, property) pair, the NON-COLOUR part of
// the value that applies in light must equal the one that applies in dark. Catching a 3px
// padding change in one theme only is precisely the job.
//
// HOW IT GRADES, and the mistake worth not repeating. The first version of this gate compared
// theme-scoped rules only to each other and flagged `.light .poker-seat-avatar { border: 1.5px
// solid ... }` as drift. It is not drift: the unscoped base rule one line above declares the
// same 1.5px, and the light rule is restating the width while changing only the colour. A gate
// that cannot see the base rule cannot tell "changed the geometry" from "kept the geometry and
// repainted it", and it will cry wolf on every well-written theme override in the sheet.
//
// So it resolves what each theme ACTUALLY gets:
//
//     effective(light) = the `.light S` declaration, else the unscoped `S` declaration
//     effective(dark)  = the `.dark  S` declaration, else the unscoped `S` declaration
//
// and fails when their non-colour signatures differ. A theme-scoped `border: 1px solid <colour>`
// over a base of `1px solid` is silent. A theme-scoped `border: 0`, or a padding one theme has
// and the other does not, is a divergence and is named with both sides.
//
// WHAT A SIGNATURE IS. Colours are erased from the value - var(), hex, rgb/hsl/oklch, the colour
// keywords - and what remains is the geometry: widths, styles, lengths, keywords. So
// `1px solid var(--lm-border)` and `1px solid #333` have the same signature and are equal here,
// which is correct: they are the same border, lit differently. Properties that are purely
// colour never reach this comparison at all.
//
// SHAPE, and why it is a ratchet rather than a wall. The shipped CSS already breaks the rule in
// a handful of places, all predating the token system. They are recorded in KNOWN, one entry per
// selector+property, and are phase 2's cleanup list. Anything not in KNOWN fails on sight, so
// the gate protects against new drift from its first run while telling the truth about the old.
//
// Adding to KNOWN to make your own change pass is the one move that defeats this gate. KNOWN
// records what was already broken when the gate was written; it is not an escape hatch. A KNOWN
// entry that stops matching is reported as CANNOT VERIFY, never silently ignored, because a pin
// that quietly stops matching is exactly how the backfill guard rotted (AGENTS.md rule 6b).
//
// Exit: 0 pass, 1 a real violation, 2 could not verify.
import { readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { THEMES, SHADOW } from './tokens.mjs';

const ROOT = path.resolve(process.argv[2] || '.');
const CSS = path.join(ROOT, 'frontend', 'src', 'index.css');

/** Leading theme scope on a single selector, e.g. ".light .card" -> ".card". */
const SCOPE = /^(?:html)?\.(dark|light)\s+|^(?:html)?\.(dark|light)(?=[:.[])|^\[data-theme[~^$*|]?="?(dark|light)"?\]\s*/i;

/** Properties that carry no geometry at all. Prefix match covers -webkit- and per-side forms. */
const COLOUR_ONLY = [
  'color', 'background-color', 'background-image', 'background', 'border-color',
  'border-top-color', 'border-right-color', 'border-bottom-color', 'border-left-color',
  'outline-color', 'fill', 'stroke', 'box-shadow', 'text-shadow', 'opacity', 'filter',
  'backdrop-filter', '-webkit-backdrop-filter', '-webkit-text-fill-color', 'caret-color',
  'accent-color', 'text-decoration-color', 'column-rule-color', 'scrollbar-color',
  'color-scheme', 'mix-blend-mode', 'background-blend-mode', '--',
];

/** Colour-carrying shorthands: they set a colour AND a width and style in one declaration. */
const SHORTHAND = [
  'border', 'border-top', 'border-right', 'border-bottom', 'border-left',
  'outline', 'column-rule', 'text-decoration', 'font', 'flex', 'grid-area',
];

/**
 * Divergences that predate this gate. Format: "selector | property | light-sig vs dark-sig".
 * Phase 2 empties this list. Nothing may be added to it.
 */
// Note what is NOT here. `.pricing-tier-card`'s transition and hover transform LOOK like
// divergences (both are declared inside a theme scope) and the first draft of this list
// recorded them. They are not: both themes declare the identical value, so the effective
// comparison resolves them equal and the gate reported the two pins as matching nothing.
// That CANNOT VERIFY was the gate catching its own author, which is the whole point of
// refusing to ignore a stale pin.
//
// Three border overrides came off this list the same way, for the other reason: `.light
// .field-shell input { border: 0 }` and its two siblings have no base rule in this sheet, so
// their counterpart width lives in a Tailwind utility on the element and cannot be read from
// here. They are counted as UNRESOLVED in the pass line rather than recorded as divergences,
// because asserting either way would be a guess.
const KNOWN = new Set([
  '.pricing-tier-card .border-2 | border-width',
  '.text-sm, .text-xs | line-height',
  '.card, .glass-panel | border-radius',
  'button | font-weight',
]);

const fail = [];
const cannot = [];

let ok = true;
try { ok = statSync(CSS).isFile(); } catch { ok = false; }
if (!ok) {
  console.error(`PARITY: CANNOT VERIFY - ${path.relative(ROOT, CSS)} is not readable, so no CSS was graded`);
  process.exit(2);
}

let css;
try { css = readFileSync(CSS, 'utf8'); } catch (e) {
  console.error(`PARITY: CANNOT VERIFY - ${e.message}`);
  process.exit(2);
}

// Strip comments first: a property name inside a comment is not a declaration.
const clean = css.replace(/\/\*[\s\S]*?\*\//g, '');

/** Erase every colour from a value; what remains is the geometry the two themes must share. */
function signature(value) {
  return value
    .replace(/\bvar\([^)]*\)/g, ' ')
    .replace(/#[0-9a-fA-F]{3,8}\b/g, ' ')
    .replace(/\b(?:rgba?|hsla?|oklch|oklab|color|color-mix|light-dark)\([^)]*\)/g, ' ')
    .replace(/\b(?:transparent|currentcolor)\b/gi, ' ')
    .replace(/!important/gi, ' ')
    .trim().replace(/\s+/g, ' ').toLowerCase();
}

/** Split a selector list, strip the theme scope from each part, and report the theme. */
function unscope(selectorList) {
  const parts = selectorList.split(',').map((s) => s.trim()).filter(Boolean);
  let theme = null;
  const bases = [];
  for (const p of parts) {
    const m = SCOPE.exec(p);
    if (m) {
      const t = (m[1] || m[2] || m[3] || '').toLowerCase();
      if (theme && theme !== t) return null; // a rule spanning both themes is not comparable
      theme = t;
      bases.push(p.replace(SCOPE, '').trim());
    } else {
      bases.push(p);
    }
  }
  return { theme, base: bases.join(', ') };
}

const RULE = /([^{}@;]+)\{([^{}]*)\}/g;
let m;
let rules = 0;
let graded = 0;
let scoped = 0;
/** key "base | prop" -> { base, light, dark } signatures */
const table = new Map();

while ((m = RULE.exec(clean)) !== null) {
  const selectorList = m[1].trim().replace(/\s+/g, ' ');
  const body = m[2];
  if (!selectorList || selectorList.startsWith('@')) continue;
  const u = unscope(selectorList);
  if (!u) continue;
  rules++;
  if (u.theme) scoped++;
  for (const decl of body.split(';')) {
    const c = decl.indexOf(':');
    if (c < 0) continue;
    const prop = decl.slice(0, c).trim().toLowerCase();
    const value = decl.slice(c + 1).trim();
    if (!prop || /[{}]/.test(prop) || !value) continue;
    if (COLOUR_ONLY.some((p) => prop === p || prop.startsWith(p))) continue;
    graded++;
    const key = `${u.base} | ${prop}`;
    if (!table.has(key)) table.set(key, {});
    const row = table.get(key);
    row[u.theme || 'base'] = signature(value);
  }
}

const seen = new Set();
let unresolved = 0;
for (const [key, row] of table) {
  if (row.light === undefined && row.dark === undefined) continue; // untouched by either theme
  const prop = key.slice(key.lastIndexOf(' | ') + 3);
  const bothThemes = row.light !== undefined && row.dark !== undefined;

  if (bothThemes) {
    if (row.light === row.dark) continue;
    seen.add(key);
    if (KNOWN.has(key)) continue;
    fail.push(`${key}\n      light gets "${row.light}", dark gets "${row.dark}" - the themes differ in more than light`);
    continue;
  }

  const only = row.light !== undefined ? 'light' : 'dark';
  const sig = row.light !== undefined ? row.light : row.dark;

  // A colour-carrying shorthand restates a width alongside the colour it is really changing.
  // Whether that width matches the other theme depends on the base, and the base is very often
  // a Tailwind utility in the JSX that this gate cannot read. Compare when the base IS in this
  // sheet; otherwise count it as unresolved and say so, rather than guess in either direction.
  if (SHORTHAND.includes(prop)) {
    if (row.base === undefined) { unresolved++; continue; }
    if (row.base === sig) continue;
    seen.add(key);
    if (KNOWN.has(key)) continue;
    fail.push(`${key}\n      ${only} overrides the base with "${sig}" where the base is "${row.base}" - the shorthand may change colour between themes, not width or style`);
    continue;
  }

  // A pure geometry, type or motion property needs no base lookup. A theme-scoped rule is an
  // override stacked ON TOP of whatever both themes share, so a padding present in one theme
  // and absent from the other is a divergence whatever that shared value happens to be. This
  // is the branch that catches a 3px padding change in light only.
  seen.add(key);
  if (KNOWN.has(key)) continue;
  fail.push(`${key}\n      ${only} alone declares "${sig}", so it stacks on top of what both themes share and only that theme moves`);
}

if (rules === 0) cannot.push('no rule matched, so this gate graded nothing');
if (scoped === 0) cannot.push('no theme-scoped rule matched, so nothing could diverge and the gate graded nothing');
if (graded === 0) cannot.push('zero non-colour declarations were inspected');

const stale = [...KNOWN].filter((k) => !seen.has(k));

// Schema parity: same token names, same shadow steps, in both value sets.
const tl = Object.keys(THEMES.light || {}), td = Object.keys(THEMES.dark || {});
for (const k of tl) if (!td.includes(k)) fail.push(`token "${k}" is defined in light but not dark`);
for (const k of td) if (!tl.includes(k)) fail.push(`token "${k}" is defined in dark but not light`);
const sl = Object.keys(SHADOW.light || {}), sd = Object.keys(SHADOW.dark || {});
for (const k of sl) if (!sd.includes(k)) fail.push(`shadow step "${k}" exists in light but not dark`);
for (const k of sd) if (!sl.includes(k)) fail.push(`shadow step "${k}" exists in dark but not light`);

if (cannot.length) {
  console.error('PARITY: CANNOT VERIFY\n  ' + cannot.join('\n  '));
  process.exit(2);
}
if (stale.length) {
  console.error('PARITY: CANNOT VERIFY - KNOWN entries matching nothing, so this gate grades less than it claims:\n  ' + stale.join('\n  '));
  process.exit(2);
}
if (fail.length) {
  console.error('PARITY: FAIL\n' + fail.map((f) => `  - ${f}`).join('\n'));
  process.exit(1);
}
console.log(`PARITY: OK (${rules} rule(s) read, ${scoped} theme-scoped, ${graded} non-colour declaration(s) resolved into ${table.size} (selector, property) pair(s); every pair resolves to the same geometry in both themes; ${KNOWN.size} pre-existing divergence(s) recorded for phase 2; ${unresolved} colour-shorthand override(s) UNRESOLVED because their base is a utility class outside this stylesheet; ${tl.length} token names and ${sl.length} shadow steps present in both value sets)`);
