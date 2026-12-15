#!/usr/bin/env node
import { execSync } from 'child_process';
import { writeFileSync } from 'fs';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';

const frontend = join(dirname(fileURLToPath(import.meta.url)), '..');
const repo = join(frontend, '..');
function git(cwd) {
  try {
    return execSync('git rev-parse HEAD', { cwd, encoding: 'utf8' }).trim();
  } catch {
    return '';
  }
}
const frontend_git = git(repo);
const payload = {
  product: 'covex',
  network: 'mainnet',
  frontend_git,
  generated_at: new Date().toISOString(),
  note: 'Written at frontend build. Overlay apply refreshes frontend_bundle after rsync.',
};
writeFileSync(join(frontend, 'public/release.json'), `${JSON.stringify(payload, null, 2)}\n`);
console.log('wrote public/release.json', frontend_git.slice(0, 12));
