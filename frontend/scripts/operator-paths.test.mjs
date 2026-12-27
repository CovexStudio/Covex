import { readFileSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';

it('keeps individual workstation paths out of tools, native fixtures and the lab record', () => {
  // Read text only. Historical operator scripts must never be imported by this test.
  const inputs = [
    ...readdirSync(new URL('./', import.meta.url)).filter(file => file.endsWith('.mjs')),
    '../src/lib/testPinnedBinaries.js',
    '../src/lib/redeemer/covenantSighashParity.test.js',
    '../../docs/covenant-lab/ACCEPTANCE.md',
  ];
  const personalRoot = /\/(?:home|Users|mnt\/[a-z]\/Users)\/[^/\s]+\/|[a-z]:[\\/]Users[\\/][^\\/\s]+[\\/]/i;
  const fixed = inputs.filter(file => personalRoot.test(readFileSync(new URL(file, import.meta.url), 'utf8')));
  expect(fixed).toEqual([]);
});

it('keeps local filenames intact including spaces and rejects escapes', async () => {
  const { homePath } = await import('./operator-paths.mjs');
  expect(homePath('work/test fixture.json')).toBe(join(homedir(), 'work', 'test fixture.json'));
  expect(() => homePath('../outside')).toThrow();
  expect(() => homePath(join(homedir(), 'outside'))).toThrow();
});

it('uses the configured capture desktop without redirecting other operator files', async () => {
  const { homePath, capturePath } = await import('./operator-paths.mjs');
  const alternate = join(homedir(), 'second desktop');
  try {
    vi.stubEnv('COVEX_CAPTURE_DESKTOP', undefined);
    expect(capturePath('tour/shots')).toBe(join(homedir(), 'Desktop', 'tour', 'shots'));
    vi.stubEnv('COVEX_CAPTURE_DESKTOP', alternate);
    expect(capturePath('tour/shots')).toBe(join(alternate, 'tour', 'shots'));
    expect(homePath('work/test fixture.json')).toBe(join(homedir(), 'work', 'test fixture.json'));
    vi.stubEnv('COVEX_CAPTURE_DESKTOP', './relative');
    expect(() => capturePath('shots')).toThrow();
  } finally {
    vi.unstubAllEnvs();
  }
});
