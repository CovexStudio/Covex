#!/usr/bin/env node
// design-scan.mjs - deterministic visual-defect scanner for frontend/src.
//
// Materialized 2026-08-12 from the dual-agent design review so the oracle is
// reproducible across sessions (the original detector agent was never checked
// in). Static and rule-based on purpose: every rule below is a plain text
// property of the source, so a finding is re-checkable by grep and a green run
// means exactly "zero matches", nothing softer.
//
// HARD rules (any finding = exit 1):
//   R1 low-contrast light text: light:text-slate-300 / light:text-slate-400,
//      including stacked variants such as light:placeholder:text-slate-400
//      (placeholder text is user-visible text under WCAG 1.4.3, and the
//      stacked form escapes the index.css remap selector entirely, shipping
//      true 3.02:1). slate-400 #94a3b8 on white is 3.02:1, slate-300 #cbd5e1
//      is 1.97:1; the repo uses them on 10-12px copy, which needs 4.5:1
//      (WCAG AA). slate-500 #64748b is 4.74:1 on white and is the minimum
//      passing step there. NOTE: an !important remap in index.css forces the
//      unstacked 300/400 variants to #334155 at runtime, so shipped pages are
//      darker than the utility says; the rule exists so usage sites say what
//      they render instead of leaning on that blanket remap (which flattened
//      the whole muted-text hierarchy when it also covered slate-500).
//   R2 bounce/elastic motion: the Tailwind bounce utility class, or a
//      cubic-bezier() whose y1/y2 leave [0,1] (overshoot), in source or CSS.
//      KNOWN GAP: motion encoded inside keyframes (an intermediate frame that
//      overshoots the final value) and framer-motion spring configs are
//      invisible to this rule; the two board-piece keyframes (anim-drop,
//      anim-pop) keep a deliberate settle for physical feel, are covered by
//      prefers-reduced-motion, and are the reason this gap is documented
//      rather than papered over.
//   R3 gradient text: bg-clip-text in JSX/TSX (decorative gradient-filled
//      type; the light-mode override selector in index.css is not a usage).
//   R4 muted text on a tinted light surface: light:text-slate-500 paired on
//      the SAME line with a tinted light background (light:bg-slate-100/200,
//      any stacked variant of those, or a bg-white alpha tint - bracketed
//      bg-white/[...] or unbracketed bg-white/10..25 - that index.css remaps
//      to the light-mode surface tokens). Measured ratios:
//      slate-500 on slate-100 4.34:1, on lm-surface-3 4.05:1, on slate-200
//      3.86:1 - all AA failures for normal text. slate-600 clears every light
//      surface (6.15:1 or better) and is the bump target. Same-line pairing
//      only: a text utility and its background split across parent and child
//      elements is a known blind spot of this rule.
//
// WARN rules (counted and printed, never fail the run - burn-down tracked in
// LOOP_REPORTS/DESIGN/STATE.md):
//   W1 text-gray-500 (4.34:1 on black, fails AA for the small sizes it styles;
//      215 uses at baseline, needs per-surface judgment to sweep).
//   W2 transition-[width] (animates layout; needs per-case design).
//
// Suppression contract (tightened after the iter-01 hostile-critic review):
//   - marker: "design-scan-allow[<rule>]: <reason>" on the finding's line or
//     the line directly above; the reason is REQUIRED (a bare marker is itself
//     a hard finding) and the rule scope is optional but recommended - an
//     unscoped marker suppresses every rule on that line.
//   - every suppression is printed, and the total is pinned: more than
//     MAX_SUPPRESSIONS suppressed findings fail the run, so the allowlist can
//     only grow through a deliberate, reviewed bump of the pin.
//
// Other known evasion shapes, none live in the tree today (grep-verified in
// the iter-01 critic report): Tailwind arbitrary animate-[bounce_...],
// dynamic `slate-${n}` class construction, JSX inside plain .js files (the
// R3 check keys on file extension), and CSS-level background-clip usages.
//
// Exit codes follow the repo convention: 0 pass, 1 findings, 2 could not
// observe (unreadable root or zero scanned files - never a pass).

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

// An optional first CLI argument overrides the scan root (used by
// design-scan.selftest.sh to feed the scanner planted-violation trees and
// prove it goes red).
const root = process.argv[2]
  ? process.argv[2]
  : join(fileURLToPath(new URL('.', import.meta.url)), '..', 'frontend', 'src');

// Raising this pin is a deliberate, reviewed change - never a drive-by edit.
const MAX_SUPPRESSIONS = 2;

const exts = new Set(['.jsx', '.tsx', '.js', '.ts', '.css']);

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) {
      if (name === '__tests__' || name === 'node_modules') continue;
      walk(p, out);
    } else if (exts.has(p.slice(p.lastIndexOf('.')))) {
      out.push(p);
    }
  }
  return out;
}

const overshoot = (line) => {
  const out = [];
  for (const m of line.matchAll(/cubic-bezier\(\s*([-\d.]+)\s*,\s*([-\d.]+)\s*,\s*([-\d.]+)\s*,\s*([-\d.]+)\s*\)/g)) {
    const y1 = Number(m[2]);
    const y2 = Number(m[4]);
    if (y1 < 0 || y1 > 1 || y2 < 0 || y2 > 1) out.push(m[0]);
  }
  return out;
};

// marker parse: { scope: 'R1'|null, reason: string|null } or null when absent.
function parseAllowMarker(line) {
  const m = /design-scan-allow(?:\[(R\d)\])?:[ \t]*(.*)$/.exec(line);
  if (!m) return null;
  const reason = (m[2] || '').replace(/\*\/.*$/, '').replace(/-->.*$/, '').trim();
  return { scope: m[1] || null, reason: reason.length ? reason : null };
}

let files;
try {
  files = walk(root);
} catch (e) {
  console.error(`design-scan: could not observe anything (unreadable root ${root}: ${e.message})`);
  process.exit(2);
}

const hard = [];
const warns = { 'W1 text-gray-500': 0, 'W2 transition-[width]': 0 };
const suppressed = [];

for (const file of files) {
  const rel = relative(join(root, '..', '..'), file).replaceAll('\\', '/');
  const isJsx = /\.[jt]sx$/.test(file);
  // Split on CRLF too: Windows working copies check most files out with \r\n,
  // and a stray \r defeats any $-anchored regex (in JS regex, the dot does not
  // match \r). This exact shape silently disabled the allow markers once;
  // the selftest now pins a CRLF-file case.
  const lines = readFileSync(file, 'utf8').split(/\r?\n/);

  lines.forEach((line, i) => {
    const findings = [];
    // The variant segment accepts plain variants (placeholder:, hover:) and
    // bracketed ones (data-[state=open]:, aria-[checked]:).
    if (/light:(?:[a-z-]+(?:\[[^\]]*\])?:)*text-slate-(300|400)\b/.test(line)) {
      findings.push({ id: 'R1', msg: 'R1 low-contrast light text (light:...text-slate-300/400, stacked variants included)' });
    }
    if (/\banimate-bounce\b/.test(line)) findings.push({ id: 'R2', msg: 'R2 bounce motion (Tailwind bounce utility)' });
    for (const bez of overshoot(line)) findings.push({ id: 'R2', msg: `R2 elastic overshoot easing ${bez}` });
    if (isJsx && /\bbg-clip-text\b/.test(line)) findings.push({ id: 'R3', msg: 'R3 gradient text (bg-clip-text)' });
    if (
      /light:text-slate-500\b/.test(line) &&
      (/light:(?:[a-z-]+(?:\[[^\]]*\])?:)*bg-slate-(100|200)\b/.test(line) || /\bbg-white\/(?:\[|10\b|15\b|20\b|25\b)/.test(line))
    ) {
      findings.push({ id: 'R4', msg: 'R4 muted slate-500 text paired with a tinted light surface (same line)' });
    }

    // A bare marker is reported once, on its OWN line only; seen via the
    // previous line it merely fails to suppress (no duplicate report).
    const ownMarker = parseAllowMarker(line);
    const marker = ownMarker || parseAllowMarker(lines[i - 1] ?? '');
    if (ownMarker && ownMarker.reason === null) {
      hard.push(`${rel}:${i + 1}  R0 bare design-scan-allow marker: a reason is required`);
    }
    for (const f of findings) {
      const canSuppress = marker && marker.reason !== null && (marker.scope === null || marker.scope === f.id);
      (canSuppress ? suppressed : hard).push(`${rel}:${i + 1}  ${f.msg}`);
    }

    if (/\btext-gray-500\b/.test(line)) warns['W1 text-gray-500'] += 1;
    if (/transition-\[width\]/.test(line)) warns['W2 transition-[width]'] += 1;
  });
}

if (files.length === 0) {
  console.error('design-scan: could not observe anything (0 files under the scan root)');
  process.exit(2);
}

console.log(`design-scan: ${files.length} files scanned`);
for (const [rule, n] of Object.entries(warns)) console.log(`  warn ${rule}: ${n} occurrence(s) (tracked, not gated)`);
for (const s of suppressed) console.log(`  allowed ${s}`);
// Hard findings print BEFORE the budget verdict so an over-budget run still
// shows every coexisting defect (complete diagnostics, one exit decision).
if (hard.length) {
  console.error(`design-scan: ${hard.length} hard finding(s):`);
  for (const f of hard) console.error(`  FAIL ${f}`);
}
const overBudget = suppressed.length > MAX_SUPPRESSIONS;
if (overBudget) {
  console.error(`design-scan: ${suppressed.length} suppression(s) exceed the pinned budget of ${MAX_SUPPRESSIONS}.`);
  console.error('Raising MAX_SUPPRESSIONS is a deliberate, reviewed change; do not do it to make a run pass.');
}
if (hard.length || overBudget) process.exit(1);
console.log('design-scan: PASS (0 hard findings)');
