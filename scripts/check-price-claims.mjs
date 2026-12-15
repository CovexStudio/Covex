#!/usr/bin/env node
// check-price-claims.mjs - the price-claim gate.
//
// Two rules, both about money the product states to a person. Neither is a blocklist: there is
// no list of forbidden figures anywhere in this file, because a gate that knows one wrong number
// only ever catches that number.
//
//   RULE 1, ARITHMETIC. Wherever a percentage and two money amounts of the same currency are
//   stated together, the gate COMPUTES whether they agree: the smaller amount must be the larger
//   one reduced by that percentage. It reports the sum it did. "60 percent off EUR 50, now EUR 20"
//   is arithmetically false (60 percent off 50 is 20 exactly - that one passes), while
//   "67 percent off EUR 50, now EUR 20" is false because 67 percent off 50 is 16.50. The gate
//   learns that by dividing, not by having been told about 67.
//
//   RULE 2, NO PRICE LITERAL IN A SHIPPED SURFACE. A price that a customer reads must be the
//   price the server is charging, so it has to arrive from the priced API and be rendered. A
//   currency amount typed into a component, in a context that presents it as a price, is a second
//   copy of a number that lives in the pricing file, free to drift from what the payment verifier
//   actually credits. That drift is not hypothetical here: a tier once advertised a price ten
//   times too small and customers paid it and were credited nothing.
//
// WHY THE TWO RULES HAVE DIFFERENT SCOPES. Rule 2 applies to the shipped interface, which must
// render prices rather than state them. Rule 1 applies to everything scanned, prose included: a
// document may quote a figure, and whatever figures it quotes have to add up.
//
// Exit codes follow this repository's standing rule that "cannot verify" must never look like a pass:
//   0  every claim checked and consistent
//   1  a claim is inconsistent, or a shipped surface states a price literal
//   2  the scan could not observe what it grades (a surface it must read is missing, or it
//      matched no file at all), which is never a pass
//
//   node scripts/check-price-claims.mjs [--root DIR]
//
// The --root override exists for the selftest, which feeds this gate trees carrying planted
// claims and demands red (AGENTS.md rule 6: a gate never seen red proves nothing).
import { readFileSync, existsSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
for (let i = 0; i < args.length; i += 2) {
  if (args[i] !== '--root') { console.error(`CANNOT VERIFY: unknown argument ${args[i]}`); process.exit(2); }
  if (!args[i + 1]) { console.error(`CANNOT VERIFY: ${args[i]} needs a value`); process.exit(2); }
}
const ri = args.indexOf('--root');
const ROOT = path.resolve(ri >= 0 ? args[ri + 1] : '.');

// ---- what is scanned -------------------------------------------------------------------------
// SHIPPED are the surfaces a customer's browser runs: both rules apply. PROSE is documentation
// that ships in the repository: rule 1 only.
const SHIPPED_DIRS = ['frontend/src'];
const SHIPPED_FILES = ['frontend/index.html'];
const PROSE_FILES = ['README.md'];
const PROSE_DIRS = ['docs'];
// Never scanned: test fixtures state deliberately wrong figures to prove other gates; the pricing
// file and the module that reads it are where prices are SUPPOSED to live; this gate and its
// selftest quote example claims in their own comments.
const SKIP = /(__tests__|\.test\.|\.spec\.|node_modules|[/\\]dist[/\\]|check-price-claims)/;
const PRICE_HOME = /(tier-pricing[^/\\]*\.json|backend[/\\]src[/\\]pricing\.rs)/;

const rel = (p) => path.relative(ROOT, p).replace(/\\/g, '/');
function walk(dir, exts, out) {
  const abs = path.join(ROOT, dir);
  if (!existsSync(abs)) return;
  for (const e of readdirSync(abs, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const p = path.join(abs, e.name);
    if (e.isDirectory()) { walk(rel(p), exts, out); continue; }
    if (!exts.some((x) => e.name.endsWith(x))) continue;
    const r = rel(p);
    if (SKIP.test(r) || PRICE_HOME.test(r)) continue;
    out.push(r);
  }
}
const shipped = [];
for (const d of SHIPPED_DIRS) walk(d, ['.js', '.jsx', '.ts', '.tsx'], shipped);
for (const f of SHIPPED_FILES) if (existsSync(path.join(ROOT, f))) shipped.push(f);
const prose = [];
for (const d of PROSE_DIRS) walk(d, ['.md'], prose);
for (const f of PROSE_FILES) if (existsSync(path.join(ROOT, f))) prose.push(f);

// NON-VACUITY. A gate whose file list quietly emptied would report OK having read nothing, which
// is the failure this repository has been bitten by more than once.
if (shipped.length === 0) { console.error(`CANNOT VERIFY: no shipped surface found under ${SHIPPED_DIRS.join(', ')}, so rule 2 grades nothing`); process.exit(2); }
if (shipped.length + prose.length === 0) { console.error('CANNOT VERIFY: nothing to scan'); process.exit(2); }

// ---- how a claim is recognised ----------------------------------------------------------------
// A money amount needs a currency token beside it, so a bare number, a CSS percentage and a
// covenant fee slider can never be mistaken for a price.
const MONEY = [
  { re: /(?:EUR|€)\s*([0-9][0-9,]*(?:\.[0-9]+)?)/gi, cur: 'EUR' },
  { re: /([0-9][0-9,]*(?:\.[0-9]+)?)\s*(?:EUR\b|euros?\b|€)/gi, cur: 'EUR' },
  { re: /([0-9][0-9,]*(?:\.[0-9]+)?)\s*KAS\b/gi, cur: 'KAS' },
  { re: /\bKAS\s*([0-9][0-9,]*(?:\.[0-9]+)?)/gi, cur: 'KAS' },
];
const PERCENT = /([0-9]+(?:\.[0-9]+)?)\s*(?:%|percent\b)/gi;
// A money amount only counts for rule 2 when it is PRESENTED as a price. Deliberately narrow:
// a liability cap in the terms, or an amount in a sentence about something else, is not a price
// claim and a gate that reddens on it would be switched off within the week.
const PRICE_CONTEXT = /\b(price[sd]?|pricing|per month|a month|\/\s*mo\b|monthly|subscription|subscribe|costs?|tier)\b/i;
const num = (s) => Number(String(s).replace(/,/g, ''));

/** Every match of a global regex in a text, as {value, index}. */
function all(re, text, group = 1) {
  const out = [];
  re.lastIndex = 0;
  for (const m of text.matchAll(re)) out.push({ value: m[group], index: m.index, text: m[0] });
  return out;
}

// ---- the scan ----------------------------------------------------------------------------------
// A claim is read in a WINDOW of three lines, because a sentence in this tree routinely wraps.
const WINDOW = 1;
const violations = [];
const checked = { windows: 0, arithmetic: 0, amounts: 0 };

for (const [files, isShipped] of [[shipped, true], [prose, false]]) {
  for (const f of files) {
    const src = readFileSync(path.join(ROOT, f), 'utf8').replace(/\r\n/g, '\n');
    const lines = src.split('\n');
    const seenLiteral = new Set();
    for (let i = 0; i < lines.length; i++) {
      const from = Math.max(0, i - WINDOW);
      const win = lines.slice(from, i + WINDOW + 1).join('\n');
      const pcts = all(PERCENT, win);
      const money = [];
      // The line the amount is actually ON, not the middle of the window: a violation must
      // point at the text it is about, or the reader goes looking in the wrong place.
      for (const { re, cur } of MONEY) for (const m of all(re, win)) {
        money.push({ cur, value: num(m.value), text: m.text, line: from + win.slice(0, m.index).split('\n').length });
      }
      if (money.length === 0) continue;
      checked.windows++;

      // RULE 1: arithmetic, whenever a percentage meets two amounts of one currency.
      for (const cur of [...new Set(money.map((m) => m.cur))]) {
        const amounts = [...new Set(money.filter((m) => m.cur === cur).map((m) => m.value))].filter((v) => v > 0);
        if (amounts.length < 2) continue;
        for (const p of pcts) {
          const pct = num(p.value);
          if (!(pct > 0 && pct < 100)) continue;
          checked.arithmetic++;
          let agrees = null;
          for (const a of amounts) for (const b of amounts) {
            if (a === b) continue;
            const expected = a * (1 - pct / 100);
            if (Math.abs(b - expected) <= Math.max(0.01, a * 0.005)) agrees = { a, b, expected };
          }
          if (!agrees) {
            const best = Math.max(...amounts);
            violations.push({
              rule: 'arithmetic',
              file: f,
              line: i + 1,
              detail: `${pct}% off ${cur} ${best} is ${cur} ${(best * (1 - pct / 100)).toFixed(2)}, and no amount stated here is that. Amounts read: ${amounts.map((x) => cur + ' ' + x).join(', ')}.`,
              quote: (lines[i] || '').trim().slice(0, 160),
            });
          }
        }
      }

      // RULE 2: no price literal in a shipped surface.
      if (!isShipped) continue;
      if (!PRICE_CONTEXT.test(win)) continue;
      for (const m of money) {
        const key = `${m.line}:${m.text}`;
        if (seenLiteral.has(key)) continue;
        seenLiteral.add(key);
        // no same-line guard: the amount carries its own line number now
        checked.amounts++;
        violations.push({
          rule: 'literal',
          file: f,
          line: m.line,
          detail: `a shipped surface states ${m.cur} ${m.value} in a price context. A price a customer reads must be the price the server charges: render it from the priced API, never type it here.`,
          quote: (lines[m.line - 1] || '').trim().slice(0, 160),
        });
      }
    }
  }
}

if (checked.windows === 0 && shipped.length + prose.length > 0) {
  console.log(`OK: no money amount is stated anywhere in ${shipped.length} shipped surface(s) and ${prose.length} prose file(s), so there is no price claim to disagree with.`);
  process.exit(0);
}
if (violations.length) {
  console.error('PRICE CLAIM GATE: FAIL');
  for (const v of violations.slice(0, 20)) {
    console.error(`  ${v.file}:${v.line}  [${v.rule}]`);
    console.error(`    ${v.detail}`);
    console.error(`    > ${v.quote}`);
  }
  if (violations.length > 20) console.error(`  ... and ${violations.length - 20} more`);
  process.exit(1);
}
console.log(`OK: ${checked.arithmetic} percentage-and-price claim(s) computed and consistent; no shipped surface states a price literal (${shipped.length} shipped surface(s), ${prose.length} prose file(s), ${checked.windows} window(s) carrying a money amount).`);
process.exit(0);
