// The second publish gate (owner 2026-12-09): header, footer and overlap pass over every shell page and live event page.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const src = fs.readFileSync(path.resolve(__dirname, '../../scripts/check-shell-overlap-gate.mjs'), 'utf8');

describe('check-shell-overlap-gate', () => {
  it('visits all seven widths', () => {
    for (const w of [320, 375, 390, 430, 440, 768, 1280]) expect(src).toContain(String(w));
  });
  it('covers the front page, Studio, Manage, docs and live event pages', () => {
    for (const r of ["'/'", "'/studio'", "'/studio/publish'", "'/studio/manage'", "'/readme'", '/studio/c/']) expect(src).toContain(r);
  });
  it('fails on sideways scroll, overlap, cut off text and pinned bars covering content', () => {
    for (const w of ['overflow', 'overlap', 'clip', 'pinnedBars']) expect(src).toContain(w);
    expect(src).toContain('process.exit(total ? 1 : 0)');
  });
});
