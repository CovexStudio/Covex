#!/usr/bin/env node
// gen-token-lint-baseline.mjs - regenerate the per-file colour-literal baseline.
//
// Run this ONLY to bank progress: after phase 2 removes literals from a file, regenerating
// lowers that file's number so the ratchet holds the new, tighter line. Running it to make a
// failing gate pass is the one move that defeats check-token-lint, because it rewrites the
// record of what was already broken into a record of whatever you just did.
//
// It refuses to write a baseline that is worse than the one on disk, which is the mechanical
// half of that rule: banking progress is allowed, banking a regression is not.
import { readFileSync, readdirSync, writeFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { SRC_ROOT, EXCLUDED, LITERAL, BASELINE_PATH, walkSources, relTo } from './token-lint-shared.mjs';

const ROOT = path.resolve(process.argv[2] || '.');
const out = {};
let total = 0;

for (const f of walkSources(path.join(ROOT, SRC_ROOT))) {
  const r = relTo(ROOT, f);
  if (EXCLUDED.includes(r)) continue;
  const n = (readFileSync(f, 'utf8').match(LITERAL) || []).length;
  if (n) { out[r] = n; total += n; }
}

const sorted = {};
for (const k of Object.keys(out).sort()) sorted[k] = out[k];

const dest = path.join(ROOT, BASELINE_PATH);
if (existsSync(dest)) {
  const prev = JSON.parse(readFileSync(dest, 'utf8'));
  const worse = Object.entries(sorted).filter(([f, n]) => n > (prev[f] ?? 0));
  if (worse.length) {
    console.error('REFUSING TO WRITE: this would raise the baseline, which banks a regression rather than progress:');
    for (const [f, n] of worse) console.error(`  ${f}: ${prev[f] ?? 0} -> ${n}`);
    console.error('\nRemove the new literals instead, or route them through a token.');
    process.exit(1);
  }
}

writeFileSync(dest, JSON.stringify(sorted, null, 2) + '\n');
console.log(`wrote ${BASELINE_PATH}: ${Object.keys(sorted).length} file(s), ${total} literal(s)`);
