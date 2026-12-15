// gb3covers (owner t255u): cover framing and cover video rules.
import { describe, it, expect } from 'vitest';
import { coverVideoUrl } from '../api.js';
import { normalizeCard, draftCard } from '../cardStyle.js';
import { coverShapeHint } from '../../../pages/StudioPublish.jsx';

const id = 'ab'.repeat(32);
describe('cover video', () => {
  it('points at the live site file only', () => {
    const p = { id, ui: { review: 'passed', version: 3 }, record: { card: { mode: 'style', video: 'media/loop.mp4' } } };
    expect(coverVideoUrl(p)).toMatch(new RegExp(`/platform/projects/${id}/cover-video\\?v=3-media%2Floop.mp4$`));
    expect(coverVideoUrl({ ...p, ui: { review: 'pending', version: 3 } })).toBe('');
    expect(coverVideoUrl({ ...p, record: { card: { mode: 'code', video: 'a.mp4' } } })).toBe('');
    expect(coverVideoUrl({ ...p, record: { card: { video: '../x.mp4' } } })).toBe('');
    expect(coverVideoUrl({ ...p, record: {} })).toBe('');
  });
  it('is kept by the card rules the server applies', () => {
    expect(normalizeCard({ video: 'cover.webm' }).video).toBe('cover.webm');
    expect(() => normalizeCard({ video: 'cover.mov' })).toThrow(/mp4 or .webm/);
    expect(() => normalizeCard({ video: '/abs.mp4' })).toThrow();
    expect(normalizeCard({}).video).toBeUndefined();
  });
  it('a new card shows the whole image', () => { expect(draftCard(null).fit).toBe('contain'); });
});
describe('cover shape', () => {
  it('is quiet for 16 by 10 and explains other shapes', () => {
    expect(coverShapeHint({ width: 1600, height: 1000 })).toBe('');
    expect(coverShapeHint({ width: 1200, height: 600 })).toMatch(/shows whole/);
  });
});
