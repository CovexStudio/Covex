import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const SRC = readFileSync(fileURLToPath(new URL('../App.jsx', import.meta.url)), 'utf8');

describe('Header has no Open app control', () => {
  it('does not mount an install chip', () => {
    expect(SRC).not.toContain('InstallAppButton');
    expect(SRC).not.toContain('requestFullscreen');
  });
});

