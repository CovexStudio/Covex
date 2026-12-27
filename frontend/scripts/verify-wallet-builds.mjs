// Compare independent release builds. Never write into a checkout's dist/.
// Each build sees only its own verified source inputs and the same npm tools.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const targets = { hosted:'web/dist', chrome:'extension/dist', firefox:'extension/dist-firefox-android' };

function fingerprint(dir) {
  const files = readdirSync(dir, { recursive:true, withFileTypes:true })
    .filter(entry => !entry.isDirectory())
    .map(entry => {
      assert(entry.isFile(), 'Unexpected output type in wallet build');
      return relative(dir, join(entry.parentPath, entry.name)).split(sep).join('/');
    }).sort();
  const hashes = {};
  for (const path of files) hashes[path] = sha256(readFileSync(join(dir, path)));
  return hashes;
}

export function verifyWalletBuilds({ site, wallet, paths }) {
  const dependencies = join(site, 'frontend/node_modules');
  const env = {
    PATH:process.env.PATH,
    NODE_PATH:dependencies,
    RAYON_NUM_THREADS:process.env.RAYON_NUM_THREADS ?? '2',
    SOURCE_DATE_EPOCH:process.env.SOURCE_DATE_EPOCH ?? '0',
  };
  if (process.env.SystemRoot) env.SystemRoot = process.env.SystemRoot;

  function build(source, root) {
    for (const path of paths) cpSync(join(source, path), join(root, path));
    const cwd = join(root, 'frontend');
    // Copy instead of symlinking. Bundler region names must be relative to
    // this frontend, just as in an ordinary release built after npm ci.
    for (const group of ['@noble', '@scure']) {
      cpSync(join(dependencies, group), join(cwd, 'node_modules', group), { recursive:true, dereference:true });
    }
    function run(script, ...args) {
      execFileSync(process.execPath, ['../wallet/'+script, ...args], { cwd, env, stdio:['ignore','ignore','inherit'] });
    }
    // These are isolated source copies without Git metadata. Production
    // provenance is verified separately by the paired release builds.
    run('web/build.mjs', '--preview');
    run('extension/build.mjs');
    run('extension/build.mjs', '--target', 'firefox-android');
    run('extension/verify-firefox-android.mjs');
    return Object.fromEntries(Object.entries(targets).map(([name, path]) =>
      [name, fingerprint(join(root,'wallet',path))]));
  }

  const temporary = mkdtempSync(join(tmpdir(), 'covex-wallet-parity-'));
  try {
    const canonical = build(site, join(temporary, 'site'));
    const standalone = build(wallet, join(temporary, 'wallet'));
    assert.deepEqual(standalone, canonical, 'Wallet artifacts differ between checkouts');
    for (const [name, files] of Object.entries(canonical)) {
      // The tree digest includes metadata and every served or packaged file,
      // not file-system timestamps, ZIP headers or platform-specific paths.
      const manifest = Object.entries(files).map(([path, hash]) => `${hash}  ${path}\n`).join('');
      console.log(`${name} · ${Object.keys(files).length} files · tree SHA-256 ${sha256(manifest)}`);
      for (const [path, hash] of Object.entries(files)) {
        if (path.endsWith('.js')) console.log(`${hash}  ${name}/${path}`);
      }
    }
  } finally {
    rmSync(temporary, { recursive:true, force:true });
  }
}
