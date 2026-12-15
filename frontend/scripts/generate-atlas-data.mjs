#!/usr/bin/env node
// generate-atlas-data.mjs - wire the gated covenant Atlas into the frontend build.
//
// THE SOURCE OF TRUTH IS docs/covenant-lab/covenant-atlas.json. That document is itself
// generated (scripts/generate-covenant-atlas.mjs) out of eight backend and frontend sources
// and byte-compared against a fresh regeneration by scripts/check-covenant-atlas-drift.sh.
// Nothing here decides anything: this script only carries those bytes into a path the
// frontend bundler can import, and splits them at ONE documented seam so a reader who wants
// the covenant roster does not have to download the 256-row opcode table first.
//
// It writes two files, both COMMITTED and both regenerated here on every `npm run build`
// (package.json prebuild):
//
//   src/generated/covenant-atlas.json       the source, byte for byte, no transformation at
//                                           all. The /atlas route imports this DYNAMICALLY,
//                                           and only when the reader opens the opcode table.
//   src/generated/covenant-atlas.core.json  the same document with exactly one key removed,
//                                           `opcodes.table`, re-serialized in the source's own
//                                           formatting. The /atlas route imports this
//                                           statically: it is everything the page shows before
//                                           anyone asks for an opcode.
//
// HAND-EDITING EITHER COPY IS WHAT THE GATE CATCHES. scripts/check-atlas-frontend-copy.sh
// regenerates both from the source into a scratch directory and byte-compares them, so a
// character typed into the copy, or a copy left stale after the Atlas moved, is exit 1 with
// the word DRIFT in it. Two copies that can disagree is the failure this repository is built
// to prevent; the gate is the reason there is only ever one.
//
// The projection is checked BOTH WAYS here, not just asserted in a comment:
//   * re-serializing the parsed source must reproduce the source bytes exactly, otherwise the
//     formatting assumption behind the core file is wrong and this script refuses (exit 2);
//   * the core file plus the copy's opcode table must recombine into the source, deep-equal,
//     otherwise the split lost or altered a row and this script refuses (exit 2).
//
// No timestamps and no commit stamps, so a regeneration on an identical tree is byte-identical.
//
// Exit codes (AGENTS.md rule 7: "cannot verify" is never a pass)
//   0  both files written
//   1  nothing (there is no partial-success verdict here)
//   2  the source is missing, unparseable, or the projection could not be proven

import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { dirname, join, resolve, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));           // frontend/scripts
const FRONTEND = resolve(HERE, '..');                            // frontend
const REPO_DEFAULT = resolve(FRONTEND, '..');                    // repo root

function die(code, msg) {
  console.error(msg);
  process.exit(code);
}

// --root / --out-dir exist for the gate and its selftest, which regenerate into a scratch
// directory and byte-compare; they are never used by the build.
let root = REPO_DEFAULT;
let outDir = join(FRONTEND, 'src', 'generated');
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i += 1) {
  if (argv[i] === '--root') { root = resolve(argv[i + 1] ?? ''); i += 1; }
  else if (argv[i] === '--out-dir') { outDir = resolve(argv[i + 1] ?? ''); i += 1; }
  else die(2, `CANNOT VERIFY: unknown argument ${argv[i]}`);
}

const SOURCE_REL = 'docs/covenant-lab/covenant-atlas.json';
const SOURCE = join(root, SOURCE_REL);
if (!existsSync(SOURCE)) die(2, `CANNOT VERIFY: the Atlas source is missing: ${SOURCE}`);

// Read as bytes and decode as UTF-8 without touching line endings: the copy has to be the
// source, not a normalization of it. .gitattributes pins both to LF for this reason.
const sourceBytes = readFileSync(SOURCE);
const sourceText = sourceBytes.toString('utf8');

let atlas;
try {
  atlas = JSON.parse(sourceText);
} catch (err) {
  die(2, `CANNOT VERIFY: the Atlas source is not valid JSON: ${err.message}`);
}

// The one structural assumption this script makes about the source's formatting. If it ever
// stops holding (a key order JS cannot round-trip, a different indent in the generator), the
// core projection below would silently emit different bytes from the same data, so refuse.
const SERIALIZE = (value) => `${JSON.stringify(value, null, 2)}\n`;
if (SERIALIZE(atlas) !== sourceText) {
  die(2, 'CANNOT VERIFY: re-serializing the parsed Atlas does not reproduce the source bytes, '
    + 'so the core projection cannot be proven to be the same document minus one key. '
    + `Regenerate ${SOURCE_REL} with its own generator and re-run.`);
}

// Minimal sanity on the shape the seam depends on. A missing table is not "an empty page",
// it is a source this script cannot split honestly.
if (!atlas.opcodes || !Array.isArray(atlas.opcodes.table) || atlas.opcodes.table.length === 0) {
  die(2, 'CANNOT VERIFY: the Atlas source carries no opcode table, so there is no seam to split on.');
}
if (!atlas.kind_roster || !Array.isArray(atlas.kind_roster.kinds) || atlas.kind_roster.kinds.length === 0) {
  die(2, 'CANNOT VERIFY: the Atlas source carries no covenant kinds, so the page would render an empty roster.');
}

// THE SEAM. `opcodes.table` is the only key removed, and it is removed from a deep clone so
// the recombination check below compares against an untouched parse of the source.
const core = JSON.parse(sourceText);
delete core.opcodes.table;
const coreText = SERIALIZE(core);

// Prove the split both ways before writing anything: recombining must give back the source.
const recombined = JSON.parse(coreText);
recombined.opcodes.table = JSON.parse(sourceText).opcodes.table;
if (SERIALIZE(recombined) !== sourceText) {
  die(2, 'CANNOT VERIFY: the core projection plus the opcode table does not recombine into the '
    + 'source document, so the split would lose or reorder data.');
}

mkdirSync(outDir, { recursive: true });
const copyPath = join(outDir, 'covenant-atlas.json');
const corePath = join(outDir, 'covenant-atlas.core.json');
writeFileSync(copyPath, sourceBytes);         // bytes, not a re-serialization
writeFileSync(corePath, coreText, 'utf8');

const kb = (n) => `${(n / 1024).toFixed(1)} KB`;
// Windows separators are normalized for the log line only (String.fromCharCode(92) is a
// backslash; writing one as a literal here has been eaten by a shell heredoc before).
const posix = (p) => p.split(String.fromCharCode(92)).join('/');
console.log(
  `OK: atlas data generated from ${SOURCE_REL}\n`
  + `  ${posix(relative(root, copyPath))} ${kb(sourceBytes.length)} (byte copy, imported on demand)\n`
  + `  ${posix(relative(root, corePath))} ${kb(Buffer.byteLength(coreText))} `
  + `(source minus opcodes.table, ${atlas.kind_roster.kinds.length} kinds, imported eagerly by the route)`,
);
process.exit(0);
