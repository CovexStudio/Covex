import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
describe('covenant check label', () => {
  it('a workspace with no known address is checked, not unavailable', async () => {
    globalThis.fetch = vi.fn(async () => ({ ok: false, status: 404, json: async () => ({}), text: async () => '' }));
    const { readWorkspaceCoin } = await import('../ideChain.js');
    const r = await readWorkspaceCoin('ab'.repeat(32), '', false, new AbortController().signal);
    expect(r.checked).toBe(true);
    expect(r.coin).toBe(null);
  });
  it('the header names a missing output instead of an unavailable check', () => {
    const src = readFileSync(path.resolve(path.dirname(new URL(import.meta.url).pathname), '../StudioIDE.jsx'), 'utf8');
    expect(src).toContain("'No open output found'");
  });
});
