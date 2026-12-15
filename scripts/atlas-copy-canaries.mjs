#!/usr/bin/env node
// atlas-copy-canaries.mjs - helper for scripts/check-atlas-frontend-copy.sh.
//
// Prints every registry name the covenant Atlas carries, in the three quoted shapes a
// JavaScript or JSX source can spell it: double-quoted, single-quoted, backtick. The gate
// greps the /atlas rendering surfaces for these fixed strings, so a page that TYPES a covenant
// kind or an opcode instead of reading it out of the document goes red.
//
// The list is derived from the Atlas passed on argv, never written down here, so it grows with
// the registry and this file never has to name a canary verbatim (the same trick
// scripts/check-covenant-atlas-drift.sh and scripts/check-forbidden-names.sh use).
//
// Exit codes: 0 printed at least one canary; 2 the Atlas could not be read, parsed, or carried
// no names at all (never a pass: a gate with no canaries grades nothing).

import { readFileSync } from 'node:fs';

const file = process.argv[2];
if (!file) {
  console.error('CANNOT VERIFY: no Atlas path was given');
  process.exit(2);
}

let atlas;
try {
  atlas = JSON.parse(readFileSync(file, 'utf8'));
} catch (err) {
  console.error(`CANNOT VERIFY: could not read or parse the Atlas: ${err.message}`);
  process.exit(2);
}

const names = new Set();
try {
  for (const row of atlas.opcodes.table) {
    names.add(row.name);
    if (row.covenant_era_overlay) names.add(row.covenant_era_overlay.name);
  }
  for (const kind of atlas.kind_roster.kinds) {
    names.add(kind.id);
    names.add(kind.variant);
  }
  for (const variant of atlas.builder_variants.variants) names.add(variant.variant);
} catch (err) {
  console.error(`CANNOT VERIFY: the Atlas does not carry the sections this scan reads: ${err.message}`);
  process.exit(2);
}

names.delete(undefined);
names.delete(null);
names.delete('');
if (names.size === 0) {
  console.error('CANNOT VERIFY: the Atlas carried no registry names, so the scan would grade nothing');
  process.exit(2);
}

// Quote characters by char code: this file must not contain a canary in a quoted shape either.
const SINGLE = String.fromCharCode(39);
const BACKTICK = String.fromCharCode(96);
const out = [];
for (const name of names) {
  out.push(JSON.stringify(name));
  out.push(SINGLE + name + SINGLE);
  out.push(BACKTICK + name + BACKTICK);
}
process.stdout.write(`${out.join('\n')}\n`);
process.exit(0);
