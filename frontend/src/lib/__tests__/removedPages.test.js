// Owner t273u, t277u: a fully spent covenant shows no cover and no event anywhere on Covex.
import { describe, expect, it } from 'vitest';
import { isRemovedPage, noteFor, parseRemovedPages } from '../removedPages.js';

const SPENT_PUCK = '2b20f536' + 'a'.repeat(56);
const SPENT_STUDIO = '36ecda6f' + 'b'.repeat(56);
const LIVE_LOCK = '725ffa30' + 'c'.repeat(56);

const body = {
  success: true,
  removed: [
    { id: SPENT_STUDIO, ids: [SPENT_STUDIO, 'e1690402' + 'd'.repeat(56)], source: 'studio' },
    { id: SPENT_PUCK, ids: [SPENT_PUCK], source: 'deploy_page' },
  ],
  notes: [{ id: '725ffa30', note: 'This lock still holds 1 KAS.' }],
};

describe('removed pages (owner t273u, t277u)', () => {
  it('reads every id of every removed row, with or without an output index', () => {
    const s = parseRemovedPages(body);
    expect(isRemovedPage(s, [SPENT_PUCK + ':0'])).toBe(true);
    expect(isRemovedPage(s, ['e1690402' + 'd'.repeat(56)])).toBe(true);
    expect(isRemovedPage(s, [SPENT_STUDIO.toUpperCase()])).toBe(true);
    expect(isRemovedPage(s, [LIVE_LOCK])).toBe(false);
  });

  it('removes nothing when the server did not answer', () => {
    expect(parseRemovedPages(null)).toBe(null);
    expect(isRemovedPage(null, [SPENT_PUCK])).toBe(false);
    expect(parseRemovedPages({ success: false, removed: [] })).toBe(null);
  });

  it('gives the server note for a coin that still holds KAS', () => {
    const s = parseRemovedPages(body);
    expect(noteFor(s, [LIVE_LOCK])).toBe('This lock still holds 1 KAS.');
    expect(noteFor(s, [SPENT_PUCK])).toBe('');
    expect(noteFor(s, [LIVE_LOCK])).not.toMatch(/[\u2013\u2014]/);
  });
});
