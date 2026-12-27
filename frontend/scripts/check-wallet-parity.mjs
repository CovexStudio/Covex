// Run from Covex/frontend. Compare tracked runtime files, including the shared
// reader and transaction helpers the public wallet tree needs to build alone.
import { execFileSync } from 'node:child_process';
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import assert from 'node:assert/strict';
import { verifyWalletBuilds } from './verify-wallet-builds.mjs';

const args = process.argv.slice(2);
const usage = 'node scripts/check-wallet-parity.mjs [path-to-Covex-Wallet] [--build] [--candidate]';
if (args.includes('--help')) {
  console.log(usage + '\n--candidate compares explicit candidate checkouts instead of requiring main.' + '\n--build also compares all hosted and extension artifacts in temporary directories.');
  process.exit(0);
}
const candidate = args.includes('--candidate');
const positions = args.filter(arg => !['--build','--candidate'].includes(arg));
assert(positions.length <= 1 && !positions[0]?.startsWith('-'), usage);
const site = resolve('..');
const wallet = resolve(positions[0] || '../../Covex-Wallet');
assert.notEqual(realpathSync(site), realpathSync(wallet), 'Use two independent checkouts.');
const shared = [
  'apiBase', 'edgeReadPace', 'exactUint', 'kasSigner', 'kaspaPublicApi', 'opcodePolicy',
  'multiparty/kaspaAddress', 'redeemer/coinStatus', 'redeemer/covenantRedeemer',
  'redeemer/pendingOutputs', 'redeemer/spendFeeBound', 'redeemer/spendSighash',
  'scriptWitness', 'spendJson', 'walletReturn',
].map(module => `frontend/src/lib/${module}.js`);

function files(cwd) {
  const git = (...argv) => execFileSync('git', argv, { cwd, encoding:'utf8' }).trimEnd();
  if (candidate) {
    // Candidate checks are also used from detached, clean release checkouts.
    // The production builder verifies both full pins and dirtiness separately.
    const head = git('rev-parse','--verify','HEAD^{commit}');
    assert.match(head,/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/);
    console.log('Candidate ' + head);
  } else assert.equal(git('branch', '--show-current'), 'main');
  const modes = new Map();
  for (const entry of git('ls-files', '--stage', '-z', '--', 'wallet', 'frontend/src/wallet', ...shared).split('\0')) {
    if (!entry || entry.includes('/__tests__/') || entry.endsWith('.md')) continue;
    const match = /^(100644|100755) [0-9a-f]+ 0\t(.+)$/.exec(entry);
    assert(match, 'Expected a tracked, unconflicted regular wallet file.');
    modes.set(match[2], match[1]);
  }
  for (const path of shared) assert(modes.has(path), `Missing tracked wallet dependency: ${path}`);
  return modes;
}
const tracked = files(site);
assert.deepEqual(files(wallet), tracked);
const paths = [...tracked.keys()];
for (const path of paths) {
  const a = resolve(site, path);
  const b = resolve(wallet, path);
  assert(lstatSync(a).isFile() && lstatSync(b).isFile(), `Expected regular files: ${path}`);
  assert.ok(readFileSync(a).equals(readFileSync(b)), path);
}
console.log('Matched ' + paths.length + ' wallet runtime files ' + (candidate ? 'between candidates.' : 'on main.'));
if (args.includes('--build')) verifyWalletBuilds({ site, wallet, paths });
