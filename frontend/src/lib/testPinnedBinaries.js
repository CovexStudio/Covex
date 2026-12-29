// Test-only helpers for the pinned SilverScript compiler and the local
// execution engine. Production code must not import this module.
import { homePath } from '../../scripts/operator-paths.mjs';
import process from 'node:process';
import { describe } from 'vitest';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';

export const PINNED_SILVERC_SHA256 = '1548bbdd442ae3bc0c554dcc224384c738ae0fa40fe679b09bd5ac443fa65a2f';

export const SILVERC_CANDIDATES = [
  process.env.SILVERC_PATH,
  process.env.COVEX_SILVERC,
  '/usr/local/bin/silverc',
  '/tmp/silverc-prod',
  homePath('.local/bin/silverc'),
];

export const TOCCATA_CANDIDATES = [
  process.env.COVEX_TOCCATA_EXEC,
  process.env.TOCCATA_EXEC,
  '/srv/covex/bin/toccata-exec',
  '/workspace/covex/wv1/toccata-exec',
  homePath('work/covex-target-toccata/release/toccata-exec'),
  homePath('work/covex-studio/backend/toccata-engine/target/release/toccata-exec'),
];

export const SILVERC_SKIP = 'skipped: pinned silverc (sha 1548bbdd) is not on this host; set SILVERC_PATH';
export const TOCCATA_SKIP = 'skipped: toccata-exec is not on this host; set COVEX_TOCCATA_EXEC';
export const POOL_GOLDEN_SKIP = 'skipped: Rust pool golden file is not on this host; set POOL_GOLDEN';

function firstExisting(paths) {
  return paths.find((p) => p && existsSync(p)) || null;
}

export function resolveSilverc() {
  return firstExisting(SILVERC_CANDIDATES);
}

export function resolveToccataExec() {
  return firstExisting(TOCCATA_CANDIDATES);
}

export function resolvePoolGolden() {
  return firstExisting([
    process.env.POOL_GOLDEN,
    '/tmp/pool-golden.json',
  ]);
}

export function silvercSha256(bin) {
  return createHash('sha256').update(readFileSync(bin)).digest('hex');
}

export function describeIf(bin, reason, name, fn) {
  const block = bin ? describe : describe.skip;
  block(bin ? name : `${name} (${reason})`, fn);
}
