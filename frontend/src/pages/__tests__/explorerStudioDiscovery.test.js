import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const EXPLORER = readFileSync(fileURLToPath(new URL('../Explorer.jsx', import.meta.url)), 'utf8');

describe('Explore shows any Studio-published funded lock', () => {
  it('does not pin individual new websites to the front of the grid', () => {
    expect(EXPLORER).not.toContain('PINNED_SITE_TX');
    expect(EXPLORER).not.toContain('pinnedSites');
  });

  it('keeps a Studio page that the crawler filed as a bare P2SH', () => {
    expect(EXPLORER).toContain('if (c?.has_custom_ui === true || c?.custom_ui_source === \'creator\') return false;');
    expect(EXPLORER).toContain("includeRaw: includeRaw || klass === 'interactive'");
  });
});
