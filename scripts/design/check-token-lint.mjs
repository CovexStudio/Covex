#!/usr/bin/env node
// check-token-lint.mjs - no NEW colour literal, anywhere, in any file.
//
// THE HONEST SHAPE OF THIS GATE. There are 791 colour literals in the graded set today (hex and
// rgb; zero oklch). A gate that simply demands zero would be red from the moment it is written
// and would stay red through every intermediate commit, which means it would be switched off and
// would protect nothing. So it holds a PER-FILE line instead: every file's count is recorded in
// token-lint-baseline.json, and a file's count may fall, never rise. A file not in the baseline
// must have zero.
//
// PER-FILE, not a total, and this is the part that was got wrong first. The first version of
// this gate compared one grand total against one baseline number. Its own selftest exposed the
// hole: with 791 literals in the tree, one new hex takes the total to 792 and is caught, but the
// moment phase 2 removes five literals from one file, someone can add three to another and the
// total still falls. A net-negative total is not the same as no regression. Per-file, the new
// hex is caught on its own file's line whatever is happening in the rest of the tree.
//
// EXCLUDED BY DESIGN, and why this is not a loophole: index.css defines the tokens, and the
// creator-facing design presets and page-builder field definitions are CONTENT, not chrome.
// They are palettes a creator picks from for their own covenant page; re-hueing them to the
// site's theme would change what a creator published, which is not this pass's business. The
// list is explicit in token-lint-shared.mjs so the exclusion is auditable rather than implicit.
//
// The baseline is banked with gen-token-lint-baseline.mjs, which refuses to raise any file's
// number. Editing token-lint-baseline.json by hand to make your change pass is the one move
// that defeats this gate.
//
// Exit: 0 pass, 1 a real violation, 2 could not verify.
import { readFileSync, statSync, existsSync } from 'node:fs';
import path from 'node:path';
import { SRC_ROOT, EXCLUDED, LITERAL, BASELINE_PATH, walkSources, relTo } from './token-lint-shared.mjs';

const ROOT = path.resolve(process.argv[2] || '.');
const SRC = path.join(ROOT, SRC_ROOT);
const BASELINE_FILE = path.join(ROOT, BASELINE_PATH);

/** Migrated onto tokens. Phase 2 appends here as each file lands. Must stay literal-free. */
const ADOPTED = [];

const cannot = [];
const fail = [];

let statOk = true;
try { statOk = statSync(SRC).isDirectory(); } catch { statOk = false; }
if (!statOk) {
  console.error(`TOKEN-LINT: CANNOT VERIFY - ${SRC_ROOT} is not a readable directory, so nothing was graded`);
  process.exit(2);
}
if (!existsSync(BASELINE_FILE)) {
  console.error(`TOKEN-LINT: CANNOT VERIFY - ${BASELINE_PATH} is missing, so there is no line to hold`);
  process.exit(2);
}

let baseline;
try { baseline = JSON.parse(readFileSync(BASELINE_FILE, 'utf8')); }
catch (e) {
  console.error(`TOKEN-LINT: CANNOT VERIFY - ${BASELINE_PATH} is unreadable: ${e.message}`);
  process.exit(2);
}

const files = walkSources(SRC);
if (files.length === 0) cannot.push('zero source files matched, so this gate graded nothing');

const counts = new Map();
let total = 0;
for (const f of files) {
  const r = relTo(ROOT, f);
  if (EXCLUDED.includes(r)) continue;
  let src;
  try { src = readFileSync(f, 'utf8'); } catch (e) { cannot.push(`cannot read ${r}: ${e.message}`); continue; }
  const n = (src.match(LITERAL) || []).length;
  counts.set(r, n);
  total += n;
  const allowed = baseline[r] ?? 0;
  if (n > allowed) {
    const firstNew = (src.match(LITERAL) || [])[0];
    fail.push(allowed === 0
      ? `${r}: ${n} colour literal(s) in a file the baseline says has none (first: ${firstNew}). Route it through a token.`
      : `${r}: ${n} colour literal(s), above its baseline of ${allowed}. The ratchet only turns one way.`);
  }
  if (ADOPTED.includes(r) && n > 0) {
    fail.push(`${r} is ADOPTED but still contains ${n} colour literal(s) (first: ${firstNewOf(src)})`);
  }
}
function firstNewOf(src) { return (src.match(LITERAL) || [])[0]; }

// A baseline entry for a file that no longer exists is a line nobody is holding. Report it:
// silently carrying it forward is how a baseline drifts into fiction (AGENTS.md rule 6b).
const orphans = Object.keys(baseline).filter((f) => !counts.has(f));

if (cannot.length) {
  console.error('TOKEN-LINT: CANNOT VERIFY\n  ' + cannot.join('\n  '));
  process.exit(2);
}
if (orphans.length) {
  console.error(`TOKEN-LINT: CANNOT VERIFY - ${BASELINE_PATH} names ${orphans.length} file(s) that no longer exist, so it grades less than it claims:\n  ` + orphans.join('\n  ') + `\n\nRegenerate with: node ${BASELINE_PATH.replace('token-lint-baseline.json', 'gen-token-lint-baseline.mjs')}`);
  process.exit(2);
}
if (fail.length) {
  console.error('TOKEN-LINT: FAIL\n  ' + fail.join('\n  '));
  process.exit(1);
}

const banked = [...counts.entries()].filter(([f, n]) => n < (baseline[f] ?? 0));
console.log(`TOKEN-LINT: OK (${counts.size} file(s) graded; ${total} literal(s) against a per-file baseline of ${Object.values(baseline).reduce((a, b) => a + b, 0)} across ${Object.keys(baseline).length} file(s); ${ADOPTED.length} adopted file(s) clean${banked.length ? `; ${banked.length} file(s) now BELOW their line - run gen-token-lint-baseline.mjs to bank it` : ''})`);
