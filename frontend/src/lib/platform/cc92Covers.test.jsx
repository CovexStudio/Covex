// cc92: Explore cards show each event's real cover from the start, never the Covex
// tile art while the cover is read, and a cover read before the card mounts is drawn on first paint.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement as h } from 'react';
import { MemoryRouter } from 'react-router-dom';
import CreatorEventCard from '../../sites/CreatorEventCard.jsx';
import { loadSvgCover, peekSvgCover, prefetchCovers } from './movingCover.js';

const ID = 'ab'.repeat(32);
const SHA = 'cd'.repeat(32);
const SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1600 1000"><rect width="1600" height="1000" fill="#123"/></svg>';
const row = (cover) => ({ project: { id: ID, record: { name: 'Checkers' }, cover }, creator_tier: 'free', sompi: '0' });
const card = (cover) => renderToStaticMarkup(h(MemoryRouter, null, h(CreatorEventCard, { row: row(cover) })));
const SRC = (p) => readFileSync(resolve(__dirname, p), 'utf8');

afterEach(() => { vi.unstubAllGlobals(); });

describe('cc92 real covers on Explore', () => {
  it('a moving SVG cover that is not read yet shows no Covex art', () => {
    const html = card({ review: 'passed', sha256: SHA, type: 'image/svg+xml' });
    expect(html).not.toContain('cx-ev-art');
    expect(html).toContain('data-cover-wait="1"');
  });

  it('a cover read before the card mounts can be read at once', async () => {
    const url = '/api/platform/projects/prefetch/cover?v=1';
    vi.stubGlobal('fetch', async () => ({ ok: true, text: async () => SVG }));
    expect(peekSvgCover(url)).toBe('');
    expect(await loadSvgCover(url)).toBe(SVG);
    await new Promise((r) => setTimeout(r, 0));
    expect(peekSvgCover(url)).toBe(SVG);
  });

  it('a failed read is tried again', async () => {
    const url = '/api/platform/projects/retry/cover?v=2';
    let n = 0;
    vi.stubGlobal('fetch', async () => { n += 1; if (n === 1) throw new Error('offline'); return { ok: true, text: async () => SVG }; });
    expect(await loadSvgCover(url)).toBe(SVG);
    expect(n).toBe(2);
  });

  it('prefetch reads SVG covers and loads image covers', async () => {
    const calls = [];
    vi.stubGlobal('fetch', async (u) => { calls.push(u); return { ok: true, text: async () => SVG }; });
    const made = [];
    vi.stubGlobal('Image', class { set src(v) { made.push(v); } });
    prefetchCovers([{ url: '/api/c/svg', svg: true }, { url: '/api/c/png', svg: false }, { url: '', svg: true }]);
    await new Promise((r) => setTimeout(r, 0));
    expect(calls).toEqual(['/api/c/svg']);
    expect(made).toEqual(['/api/c/png']);
  });

  it('Explore starts reading covers as soon as the list is known, and image covers are not lazy', () => {
    expect(SRC('./useCreatorEvents.js')).toContain('prefetchCovers(projects.map(');
    const cardSrc = SRC('../../sites/CreatorEventCard.jsx');
    expect(cardSrc).not.toContain('loading="lazy"');
    expect(cardSrc).toContain('data-cover-fallback="1"');
  });
});
