#!/usr/bin/env node
// Owner rule t55u: Covex's own pre-made pages, events, markets or rooms never return;
// only user-published covenants appear.
//
// Usage: node scripts/check-no-premade.mjs <built-dir> [--allow-redirect-shells]
//
// Fails (exit 1) when
//  - the built dir has a route folder for a removed page. With --allow-redirect-shells
//    (the staged release, where nginx needs a file to serve the client redirect), a
//    removed folder may only hold index.html files byte-identical to the root shell;
//  - JS reachable from the root index.html carries a house site name or hall label as
//    visible copy: a whole string literal ('Name', "Name", `Name`) or HTML text (>Name<).
// Names come from scripts/no-premade-denylist.json.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkPlatformGeneric } from './check-platform-generic.mjs';
import { checkNoStandalone } from './check-no-standalone.mjs';
import { checkVisitorCopy } from './check-visitor-copy.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const deny = JSON.parse(readFileSync(join(here, 'no-premade-denylist.json'), 'utf8'));
const args = process.argv.slice(2);
const dir = args.find((a) => !a.startsWith('--'));
const allowShells = args.includes('--allow-redirect-shells');
if (!dir || !existsSync(join(dir, 'index.html'))) {
  console.error('check-no-premade: pass a built dir that has index.html');
  process.exit(2);
}

const problems = [];
const sha = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');
const rootShell = sha(join(dir, 'index.html'));

function walk(path, out = []) {
  for (const name of readdirSync(path)) {
    const p = join(path, name);
    if (statSync(p).isDirectory()) walk(p, out); else out.push(p);
  }
  return out;
}

for (const route of deny.routes) {
  const folder = join(dir, route);
  if (!existsSync(folder)) continue;
  if (!allowShells) { problems.push(`route folder for a removed page: /${route}`); continue; }
  for (const file of walk(folder)) {
    const rel = relative(dir, file);
    if (!file.endsWith('index.html')) problems.push(`removed route holds a file that is not a redirect shell: ${rel}`);
    else if (sha(file) !== rootShell) problems.push(`removed route has its own page, not the redirect shell: ${rel}`);
  }
}

// JS reachable from the root shell: script src, modulepreload, then every chunk named inside a chunk.
const assets = join(dir, 'assets');
const chunkRe = /([A-Za-z0-9_.-]+-[A-Za-z0-9_-]{8}\.js)/g;
const queue = [];
const seen = new Set();
const html = readFileSync(join(dir, 'index.html'), 'utf8');
for (const m of html.matchAll(chunkRe)) queue.push(m[1]);
while (queue.length) {
  const name = queue.shift();
  if (seen.has(name)) continue;
  const file = join(assets, name);
  if (!existsSync(file)) continue;
  seen.add(name);
  for (const m of readFileSync(file, 'utf8').matchAll(chunkRe)) if (!seen.has(m[1])) queue.push(m[1]);
}
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const sources = [['index.html', html], ...[...seen].map((n) => [`assets/${n}`, readFileSync(join(assets, n), 'utf8')])];
for (const label of deny.names) {
  const e = esc(label);
  const re = new RegExp(`(['"\`])${e}\\1|>\\s*${e}\\s*<`);
  for (const [name, text] of sources) {
    if (re.test(text)) problems.push(`house name "${label}" is visible copy in ${name}`);
  }
}

// The house filter must ship: every house creator wallet and the plain-record marker
// appear in the reachable JS, and the entry chunk makes no house room API call.
const allText = sources.map(([, t]) => t).join('\n');
for (const addr of deny.houseCreators || []) if (!allText.includes(addr)) problems.push(`house creator filter is missing ${addr}`);
for (const mark of deny.shippedMarkers || []) if (!allText.includes(mark)) problems.push(`house record view is missing (${mark})`);
const entryName = (html.match(/assets\/(index-[A-Za-z0-9_-]{8}\.js)/) || [])[1];
const entryText = entryName && existsSync(join(assets, entryName)) ? readFileSync(join(assets, entryName), 'utf8') : '';
for (const path of deny.entryApiDeny || []) if (entryText.includes(`'${path}'`) || entryText.includes(`"${path}"`) || entryText.includes(`\`${path}\``)) problems.push(`entry chunk still calls ${path}`);

// grokbot3 CC-55: the creator tools stay generic (scripts/check-platform-generic.mjs).
const generic = checkPlatformGeneric();
for (const n of generic.notes) console.log(`check-platform-generic: note: ${n}`);
problems.push(...generic.problems);
// Owner t227u to t231u: no standalone creator site, page, path or list (scripts/check-no-standalone.mjs).
problems.push(...checkNoStandalone().problems);
// grokbot2 CC-AUDIT-COPY (owner t44u, t45u): visitor copy keeps the RULES.md copy rules (scripts/check-visitor-copy.mjs).
const copy = checkVisitorCopy();
for (const n of copy.notes) console.log(`check-visitor-copy: note: ${n}`);
problems.push(...copy.problems.map((x) => `visitor copy: src/${x.file}:${x.line}: ${x.problems.join(', ')}: ${x.text}`));

if (problems.length) {
  console.error(`check-no-premade: ${problems.length} problem(s)\n  ${problems.join('\n  ')}`);
  console.error(deny.rule);
  process.exit(1);
}
console.log(`check-no-premade: ok (${seen.size} chunks, ${deny.names.length} names, ${deny.routes.length} routes${allowShells ? ', redirect shells allowed' : ''}; generic: ${generic.files} quarantined Studio files, ${generic.routes} legacy routes)`);
