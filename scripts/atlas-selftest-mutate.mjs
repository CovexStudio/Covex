#!/usr/bin/env node
// atlas-selftest-mutate.mjs - the mutations scripts/check-atlas-frontend-copy.selftest.sh needs
// in order to watch that gate go red. Kept out of the selftest so neither file has to spell a
// registry name or a fragile inline node program.
//
//   one-char   <in> <out>    copy <in> to <out> with exactly ONE character changed. The smallest
//                            hand edit there is, which is the point: the gate must catch it.
//   plant-name <atlas> <file> append an inert comment line to <file> carrying a registry name
//                            LIFTED OUT OF <atlas>, in a quoted shape. Nothing here names it.
//
// Exit codes: 0 the mutation was written; 2 it could not be (never a pass for the caller).

import { readFileSync, writeFileSync } from 'node:fs';

const [mode, a, b] = process.argv.slice(2);
const die = (msg) => { console.error(`CANNOT VERIFY: ${msg}`); process.exit(2); };
if (!mode || !a || !b) die('usage: atlas-selftest-mutate.mjs <one-char|plant-name> <in> <out>');

if (mode === 'one-char') {
  const bytes = readFileSync(a);
  if (bytes.length === 0) die(`${a} is empty, so there is nothing to mutate`);
  // Find a digit and bump it. A digit is guaranteed present (byte values, counts) and changing
  // one keeps the file valid JSON, so the gate cannot pass by rejecting a parse error instead of
  // reporting drift.
  const ZERO = 0x30;
  const NINE = 0x39;
  let at = -1;
  for (let i = 0; i < bytes.length; i += 1) {
    if (bytes[i] >= ZERO && bytes[i] < NINE) { at = i; break; }
  }
  if (at === -1) die(`${a} contains no digit below nine to bump, so no one-character edit was made`);
  const out = Buffer.from(bytes);
  out[at] = bytes[at] + 1;
  writeFileSync(b, out);
  process.exit(0);
}

if (mode === 'plant-name') {
  let atlas;
  try {
    atlas = JSON.parse(readFileSync(a, 'utf8'));
  } catch (err) {
    die(`could not parse the Atlas at ${a}: ${err.message}`);
  }
  const name = atlas?.kind_roster?.kinds?.[0]?.id ?? atlas?.opcodes?.table?.[0]?.name;
  if (!name) die('the Atlas carried no registry name to plant, so nothing was mutated');
  const existing = readFileSync(b, 'utf8');
  const line = `\n// planted by the selftest: ${JSON.stringify(name)}\n`;
  writeFileSync(b, existing + line, 'utf8');
  process.exit(0);
}

die(`unknown mode ${mode}`);
