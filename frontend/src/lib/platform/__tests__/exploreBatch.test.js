// Explore batch: one answer for the list, removed pages and coin reads; covers in one answer.
import { describe, it, expect, beforeEach } from 'vitest';
import { fingerprint } from '../publication.js';
import { setCoverData, coverUrl, resetCoverDataForTest, getExploreCovers } from '../api.js';
import { acceptRemovedPagesBody, fetchRemovedPages, resetRemovedPagesForTest, isRemovedPage } from '../../removedPages.js';

const A = 'a'.repeat(64);
const B = 'b'.repeat(64);

describe('explore batch', () => {
  beforeEach(() => { resetCoverDataForTest(); resetRemovedPagesForTest(); });

  it('uses a batched cover only when its sha matches the project record', () => {
    const p = { id: A, cover: { review: 'passed', sha256: fingerprint('x') } };
    expect(coverUrl(p)).toContain('/platform/projects/' + A + '/cover?v=');
    setCoverData({ [A]: { sha256: 'e'.repeat(64), type: 'image/png', data: btoa('x') } });
    expect(coverUrl(p)).toContain('/cover?v=');
    expect(setCoverData({ [A]: { sha256: fingerprint('x'), type:'image/png', data:btoa('y') } })).toBe(0);
    setCoverData({ [A]: { sha256: fingerprint('x'), type: 'image/png', data: btoa('x') } });
    expect(coverUrl(p)).toMatch(/^(blob:|data:image\/png)/);
    expect(coverUrl({ id: A, cover: { review: 'pending', sha256: fingerprint('x') } })).toBe('');
  });

  it('keeps the removed list from the Explore answer and does not ask again', async () => {
    const st = acceptRemovedPagesBody({ removed: [{ id: B }], complete: true });
    expect(isRemovedPage(st, [B])).toBe(true);
    let asked = 0;
    const old = globalThis.fetch;
    globalThis.fetch = async () => { asked += 1; return { ok: true, json: async () => ({ removed: [] }) }; };
    try {
      const again = await fetchRemovedPages();
      expect(asked).toBe(0);
      expect(isRemovedPage(again, [B])).toBe(true);
    } finally { globalThis.fetch = old; }
  });

  it('refuses a covers answer without covers', async () => {
    const fetchImpl = async () => ({ ok: true, json: async () => ({ ok: true }) });
    await expect(getExploreCovers('k', { fetchImpl })).rejects.toThrow();
  });
});
