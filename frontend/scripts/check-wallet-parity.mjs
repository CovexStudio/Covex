// Run from Covex/frontend. Compare only tracked wallet runtime inputs.
// Wallet-only test adapters do not import the private site harness.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import assert from 'node:assert/strict';
const site = resolve('..');
const wallet = resolve(process.argv[2] || '../../Covex-Wallet');
function files(cwd) {
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
  assert.equal(git('branch', '--show-current'), 'main');
  return git('ls-files', '-z', 'wallet', 'frontend/src/wallet').split('\0')
    .filter(p => p && !p.includes('/__tests__/') && !p.endsWith('.md'));
}
const paths = files(site);
assert.deepEqual(files(wallet), paths);
for (const path of paths) {
  assert.ok(readFileSync(resolve(site, path)).equals(readFileSync(resolve(wallet, path))), path);
}
console.log('Matched ' + paths.length + ' wallet runtime files on main.');
