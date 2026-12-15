// Owner 2026-12-09 (covers v7): a creator's own card image or video is never dimmed by Covex.
import { describe, it, expect } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement as h } from 'react';
import { MemoryRouter } from 'react-router-dom';
import CreatorEventCard from '../CreatorEventCard.jsx';

const ID = 'cd'.repeat(32);
const row = (extra = {}, record = {}) => ({ project: { id: ID, record: { name: 'Night swim', summary: 'Swim at night.', ...record }, ...extra }, creator_tier: null, sompi: 100000000, instances: [{ value: 100000000, unspent: true }], counts: { open: 1, live: 0, done: 0 } });
const render = (r, preview = null) => renderToStaticMarkup(h(MemoryRouter, null, h(CreatorEventCard, { row: r, preview })));
const passed = (type) => ({ cover: { review: 'passed', sha256: 'ef'.repeat(32), type, width: 1600, height: 1000 } });

describe('the card shade', () => {
  it('stays over the Covex art when the event has no card image', () => {
    expect(render(row())).toContain('cs-xcard-shade');
  });
  it('is not drawn over a card image', () => {
    expect(render(row(passed('image/png')))).not.toContain('cs-xcard-shade');
  });
  it('is not drawn over a moving SVG card image', () => {
    expect(render(row(passed('image/svg+xml')))).not.toContain('cs-xcard-shade');
  });
  it('is not drawn over a designed card with a card image either', () => {
    const card = { accent: '#ffd36a', bg: 'gradient', bg_a: '#1a1636', bg_b: '#090814', fit: 'contain', show: ['pot'], badge: 'Dec 31' };
    const html = render(row(passed('image/svg+xml'), { card }));
    expect(html).toContain('data-card-style="style"');
    expect(html).not.toContain('cs-xcard-shade');
  });
  it('the Studio preview of a card image is not dimmed', () => {
    const html = render(row(), { card: null, coverSrc: 'data:image/png;base64,AAAA', code: '', videoSrc: '' });
    expect(html).not.toContain('cs-xcard-shade');
  });
});
