import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const repo = join(dirname(fileURLToPath(import.meta.url)), '../../../..');

describe('the two site rules stay pinned', () => {
  it('keeps the tab on Covex and keeps an em dash off the site', () => {
    const out = execFileSync('bash', ['scripts/check-site-rules.sh'], {
      cwd: repo,
      encoding: 'utf8',
    });
    expect(out).toContain('tab title Covex');
    expect(out).toContain('no em dash');
    expect(out).toContain('text stays in its box');
  });
});
