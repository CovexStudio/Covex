#!/usr/bin/env node
// check-no-automatic-charge-claims.mjs - no shipped surface may say we take money by itself.
//
// THE PROMISE THIS PROTECTS. Nothing here charges anyone. A renewal is a PROMPT: the wallet
// asks, the person signs, and the payment then follows the same path any first payment does.
// There is no stored payment method, no standing authorisation, and no code anywhere that can
// move a customer's funds without their signature on that specific transaction.
//
// So a sentence like "renews automatically each month" is not a wording preference. It is a
// promise the code cannot keep, in the direction that costs a customer money they did not agree
// to, and it is the exact class of claim the honesty rules in this repository exist to catch.
//
// WHY THIS IS NOT A BLOCKLIST, and could not be. The honest copy contains the very words a
// blocklist would ban: "Nothing recurs and nothing auto-charges" and "No recurring charges,
// ever" both say "recur" and "charge", and both are true and wanted. A gate that reddened on
// those would be switched off within the week, and rightly.
//
// THE RULE. A sentence that mentions renewal, recurrence or being charged is a violation UNLESS
// it carries one of two exonerations, each of which changes what the sentence MEANS:
//
//   DENIAL       - the sentence says it does not happen ("nothing recurs", "no recurring
//                  charges, ever", "never auto-renews"). Honest, and the copy we ship today.
//   YOUR ACTION  - the sentence says the person acts ("you approve each payment", "you sign it
//                  in your wallet", "one tap, you confirm"). Also honest, and it is what the
//                  renewal prompt will say.
//
// Anything else claims the charge happens on its own, which is the thing that is not true.
//
// Exit codes follow this repository's standing rule that "cannot verify" must never look like a
// pass:
//   0  every sentence that mentions charging is either a denial or names the person's action
//   1  a shipped surface claims a charge happens by itself
//   2  the scan could not observe what it grades, which is never a pass
//
//   node scripts/check-no-automatic-charge-claims.mjs [--root DIR]
//
// The --root override exists for the selftest, which feeds this gate trees carrying planted
// claims and demands red (AGENTS.md rule 6: a gate never seen red proves nothing).
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
for (let i = 0; i < args.length; i += 2) {
  if (args[i] !== '--root') { console.error(`CANNOT VERIFY: unknown argument ${args[i]}`); process.exit(2); }
  if (!args[i + 1]) { console.error(`CANNOT VERIFY: ${args[i]} needs a value`); process.exit(2); }
}
const ri = args.indexOf('--root');
const ROOT = path.resolve(ri >= 0 ? args[ri + 1] : '.');

// ---- what is scanned ---------------------------------------------------------------------------
// SHIPPED is what a customer's browser runs and reads. PROSE is documentation that ships in the
// repository and is quoted at people.
const SHIPPED_DIRS = ['frontend/src'];
const SHIPPED_FILES = ['frontend/index.html'];
const PROSE_FILES = ['README.md'];
const PROSE_DIRS = ['docs'];
// Never scanned: test fixtures state the forbidden sentence on purpose to prove other checks,
// and this gate and its selftest quote example claims in their own comments.
const SKIP = /(__tests__|\.test\.|\.spec\.|node_modules|[/\\]dist[/\\]|check-no-automatic-charge-claims)/;

const rel = (p) => path.relative(ROOT, p).replace(/\\/g, '/');
function walk(dir, exts, out) {
  const abs = path.join(ROOT, dir);
  if (!existsSync(abs)) return;
  for (const e of readdirSync(abs, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const p = path.join(abs, e.name);
    if (e.isDirectory()) { walk(rel(p), exts, out); continue; }
    if (!exts.some((x) => e.name.endsWith(x))) continue;
    const r = rel(p);
    if (SKIP.test(r)) continue;
    out.push(r);
  }
}
const files = [];
for (const d of SHIPPED_DIRS) walk(d, ['.js', '.jsx', '.ts', '.tsx'], files);
for (const f of SHIPPED_FILES) if (existsSync(path.join(ROOT, f))) files.push(f);
const shippedCount = files.length;
for (const d of PROSE_DIRS) walk(d, ['.md'], files);
for (const f of PROSE_FILES) if (existsSync(path.join(ROOT, f))) files.push(f);

// NON-VACUITY. A gate whose file list quietly emptied would report OK having read nothing.
if (shippedCount === 0) {
  console.error(`CANNOT VERIFY: no shipped surface found under ${SHIPPED_DIRS.join(', ')}, so this grades nothing`);
  process.exit(2);
}

// ---- how a claim is recognised -----------------------------------------------------------------
// The subject: renewal, recurrence, or money being taken.
const CHARGE_CLAIM = /\b(auto-?renew(s|ed|ing|al)?|renew(s|ed|ing|al)?|recur(s|ring|rence)?|auto-?charg(e|es|ed|ing)|charg(e|es|ed|ing)|bill(s|ed|ing)?|debit(s|ed|ing)?|subscription)\b/i;
// The word that makes it a claim about something happening BY ITSELF rather than a description
// of what a person does.
const BY_ITSELF = /\b(automatic(ally)?|auto|each month|every month|monthly|per month|on its own|for you|without (you|any) )\b/i;

// EXONERATION 1: the sentence denies it.
const DENIAL = /\b(no|not|never|nothing|none|without|cannot|can't|won't|will not|does not|doesn't|do not|don't|no longer|neither|nor)\b/i;
// EXONERATION 2: the sentence names the person's own action. A renewal that a person signs is
// exactly what this product does, and saying so plainly must stay legal.
const YOUR_ACTION = /\b(you (approve|approves|sign|signs|confirm|confirms|authorise|authorize|choose|choos(e|es)|pay|pays|tap|taps|decide|decides)|your (approval|signature|wallet signs)|one tap|prompts? you|ask(s)? you|with your (approval|consent|signature)|you are asked|manually)\b/i;

/** Split a text into sentence-ish spans, keeping enough context to judge one claim. */
function sentences(text) {
  return text
    .split(/(?<=[.!?])\s+|\n/)
    .map((s) => s.trim())
    .filter(Boolean);
}

// ---- the scan ------------------------------------------------------------------------------------
const violations = [];
let sentencesRead = 0;
let claimsJudged = 0;

for (const f of files) {
  const src = readFileSync(path.join(ROOT, f), 'utf8').replace(/\r\n/g, '\n');
  const lines = src.split('\n');
  for (let i = 0; i < lines.length; i++) {
    for (const s of sentences(lines[i])) {
      sentencesRead++;
      if (!CHARGE_CLAIM.test(s)) continue;
      if (!BY_ITSELF.test(s)) continue;
      claimsJudged++;
      if (DENIAL.test(s)) continue;
      if (YOUR_ACTION.test(s)) continue;
      violations.push({ file: f, line: i + 1, quote: s.slice(0, 180) });
    }
  }
}

if (violations.length) {
  console.error('AUTOMATIC-CHARGE CLAIM GATE: FAIL');
  for (const v of violations.slice(0, 20)) {
    console.error(`  ${v.file}:${v.line}`);
    console.error(`    > ${v.quote}`);
    console.error('    This says a charge happens by itself. Nothing here can charge anyone: a');
    console.error('    renewal is a prompt the person signs. Say what actually happens, or say');
    console.error('    plainly that it does not happen.');
  }
  if (violations.length > 20) console.error(`  ... and ${violations.length - 20} more`);
  process.exit(1);
}
console.log(`OK: ${claimsJudged} sentence(s) about renewal or charging, every one of them either a denial or naming the person's own action (${shippedCount} shipped surface(s), ${files.length - shippedCount} prose file(s), ${sentencesRead} sentence(s) read).`);
process.exit(0);
