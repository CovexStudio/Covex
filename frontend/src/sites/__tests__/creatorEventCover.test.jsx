// CC-COVER (grokbot2): a creator event shows its reviewed card image on its Explore card and at the
// top of its page. Without a reviewed image the card draws Covex art from the event id (no stock
// image) and the page draws nothing at all.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement as h } from 'react';
import { MemoryRouter } from 'react-router-dom';
import CreatorEventCard from '../CreatorEventCard.jsx';
import { coverUrl } from '../../lib/platform/api.js';

const ID = 'ab'.repeat(32);
const SHA = 'cd'.repeat(32);
const row = (cover) => ({ project: { id: ID, record: { name: 'Night swim' }, cover }, creator_tier: 'free', sompi: '0' });
const card = (cover) => renderToStaticMarkup(h(MemoryRouter, null, h(CreatorEventCard, { row: row(cover) })));
const SRC = (p) => readFileSync(resolve(__dirname, '..', p), 'utf8');

describe('event cover', () => {
  it('coverUrl only answers for a cover whose review passed', () => {
    expect(coverUrl({ id: ID, cover: { review: 'passed', sha256: SHA } })).toMatch(new RegExp(`/platform/projects/${ID}/cover\\?v=${SHA.slice(0, 16)}$`));
    expect(coverUrl({ id: ID, cover: { review: 'pending', sha256: SHA } })).toBe('');
    expect(coverUrl({ id: ID, cover: { review: 'flagged', sha256: SHA } })).toBe('');
    expect(coverUrl({ id: ID })).toBe('');
  });

  it('the Explore card shows the reviewed cover', () => {
    const html = card({ review: 'passed', sha256: SHA });
    expect(html).toContain('class="cx-ev-cover"');
    expect(html).toContain(`/platform/projects/${ID}/cover?v=${SHA.slice(0, 16)}`);
    expect(html).not.toContain('cx-ev-art');
  });

  it('without a reviewed cover the card draws Covex art from the id, never an outside image', () => {
    for (const cover of [undefined, { review: 'pending', sha256: SHA }]) {
      const html = card(cover);
      expect(html).toContain('cx-ev-art');
      expect(html).not.toMatch(/<img/);
    }
  });

  it('the event page draws the whole cover, tokens filled, under the trust bar and nothing when there is none', () => {
    const page = SRC('CreatorEventPage.jsx');
    expect(page).toMatch(/import \{[^}]*\bcoverUrl\b[^}]*\} from '\.\.\/lib\/platform\/api\.js'/);
    expect(page).toMatch(/const cover = coverUrl\(project\);/);
    expect(page).toMatch(/\{cover && !integrated[^?]{0,80}\? <EventCover url=\{cover\} svg=\{isSvgCover\(project\.cover\)\}/);
    expect(page).toMatch(/renderCoverSvg\(text, /);
    expect(page.indexOf('<EventCover')).toBeGreaterThan(page.indexOf('className="ps-trust"'));
    const css = SRC('projectSite.css');
    expect(css).toMatch(/\.ps-cover-img \{[^}]*object-fit: contain/);
  });
});
