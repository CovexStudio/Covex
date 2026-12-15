#!/usr/bin/env node
// Ensure every removed route in no-premade-denylist.json has a redirect shell
// in a staged release: a folder whose index.html is byte-identical to the root
// shell. Nginx on covex.studio uses try_files $uri $uri/index.html =404, so a
// missing folder (today: raffle-king) never reaches the App.jsx Navigate.
//
// Usage: node scripts/ensure-redirect-shells.mjs <stage-dir>
//
// Call this only on the staged release, after live shells are copied and
// before check-no-premade.mjs --allow-redirect-shells. Do not run it on a
// Vite dist: the dist check rejects removed route folders.

import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const deny = JSON.parse(readFileSync(join(here, 'no-premade-denylist.json'), 'utf8'));
const dir = process.argv[2];
const root = dir && join(dir, 'index.html');
if (!dir || !existsSync(root)) {
  console.error('ensure-redirect-shells: pass a staged dir that has index.html');
  process.exit(2);
}

const problems = [];
const created = [];
const kept = [];

function walk(path, out = []) {
  for (const name of readdirSync(path)) {
    const p = join(path, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

const rootBytes = readFileSync(root);
for (const route of deny.routes) {
  const folder = join(dir, route);
  const shell = join(folder, 'index.html');
  if (!existsSync(folder)) {
    mkdirSync(folder, { recursive: true });
    copyFileSync(root, shell);
    created.push(route);
    continue;
  }
  if (!existsSync(shell)) {
    problems.push(`removed route /${route} exists without index.html`);
    continue;
  }
  const before = problems.length;
  for (const file of walk(folder)) {
    if (!file.endsWith('index.html')) {
      problems.push(`removed route holds a file that is not a redirect shell: ${relative(dir, file)}`);
    } else if (!readFileSync(file).equals(rootBytes)) {
      problems.push(`removed route has its own page, not the redirect shell: ${relative(dir, file)}`);
    }
  }
  if (problems.length === before) kept.push(route);
}

if (problems.length) {
  console.error(`ensure-redirect-shells: ${problems.length} problem(s)\n  ${problems.join('\n  ')}`);
  process.exit(1);
}
const createdNote = created.length ? `; created: ${created.join(', ')}` : '';
console.log(`ensure-redirect-shells: ok (created ${created.length}, kept ${kept.length}, ${deny.routes.length} routes)${createdNote}`);
