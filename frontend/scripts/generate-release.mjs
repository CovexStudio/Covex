#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const FULL_SHA = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;

function checkout(dir, key, required, env) {
  const pin = env[key];
  if ((required || pin !== undefined) && !FULL_SHA.test(pin ?? '')) {
    throw new Error(`${key} must be a full lowercase commit ID`);
  }
  const git = (...args) => execFileSync('git', ['--no-optional-locks', ...args], {
    cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
  let head, dirty;
  try {
    if (realpathSync(dir) !== realpathSync(git('rev-parse', '--show-toplevel'))) {
      throw new Error('Parent repository');
    }
    head = git('rev-parse', '--verify', 'HEAD^{commit}');
    dirty = Boolean(git('status', '--porcelain', '--untracked-files=normal'));
  } catch {
    if (required || pin) throw new Error(`${key} needs a verifiable Git checkout`);
    return { head: null, dirty: true };
  }
  if (pin && pin !== head) throw new Error(`${key} does not match the checkout`);
  if (required && dirty) throw new Error(`${key} checkout contains uncommitted changes`);
  return { head, dirty };
}

// GITHUB_SHA can describe the triggering workflow instead of the selected release.
export function releaseIdentity(frontend, {preview = false, env = process.env} = {}) {
  const site = checkout(resolve(frontend, '..'), 'COVEX_COMMIT_SHA', !preview, env);
  const wallet = checkout(resolve(frontend, '../../Covex-Wallet'), 'COVEX_WALLET_COMMIT_SHA', !preview, env);
  return {
    commit: site.head, wallet_commit: wallet.head,
    dirty: site.dirty || wallet.dirty, release: !preview,
  };
}

export function buildStamp(protocolVersion) {
  let frontend, identity, preview;
  return {
    name: 'covex-build-stamp',
    apply: 'build',
    config(config, {mode}) {
      frontend = resolve(config.root || process.cwd());
      preview = mode === 'preview';
      identity = releaseIdentity(frontend, {preview});
      // This value belongs to the running bundle. Fetching both sides of
      // the comparison from the network would miss an old open tab.
      return {define:{__COVEX_SITE_BUILD__: JSON.stringify({...identity,protocol_version:protocolVersion})}};
    },
    configResolved(config) {
      if (realpathSync(config.root)!==realpathSync(frontend)) throw new Error('Checkout root changed during configuration.');
    },
    generateBundle() {
      const current = releaseIdentity(frontend, {preview});
      if (JSON.stringify(current) !== JSON.stringify(identity)) {
        throw new Error('Checkout changed during the build. Start a fresh build.');
      }
      const epoch = process.env.SOURCE_DATE_EPOCH;
      const builtAt = (epoch === undefined ? new Date() : new Date(Number(epoch) * 1000)).toISOString();
      const documents = {
        'build-info.json': {...identity, protocol_version: protocolVersion, builtAt},
        'release.json': {
          product: 'covex', network: 'mainnet', frontend_git: identity.commit,
          wallet_commit: identity.wallet_commit, generated_at: builtAt,
          release: identity.release, dirty: identity.dirty,
        },
      };
      for (const [fileName, doc] of Object.entries(documents)) {
        this.emitFile({type: 'asset', fileName, source: JSON.stringify(doc) + '\n'});
      }
    },
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    console.log(JSON.stringify(releaseIdentity(process.cwd())));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
