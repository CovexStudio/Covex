// old spent events must not come back on Explore when the server answers with an empty
// or short removed list because its Kaspa node could not be read at that moment.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fetchRemovedPages, isRemovedPage, mergeRemovedPages, parseRemovedPages, resetRemovedPagesForTest } from '../removedPages.js';
import { REMOVED_FLOOR } from '../removedPagesFloor.js';
import { looksUnread } from '../platform/useCreatorEvents.js';

// No DOM library in this repo: a small in-memory localStorage for the browser-storage paths.
const mem = new Map();
globalThis.localStorage = { getItem: (k) => (mem.has(k) ? mem.get(k) : null), setItem: (k, v) => { mem.set(k, String(v)); }, removeItem: (k) => { mem.delete(k); }, clear: () => { mem.clear(); } };

const A = 'aa'.repeat(32);
const B = 'bb'.repeat(32);
const C = 'cc'.repeat(32);
const LIVE = 'a2539c34' + 'e'.repeat(56);
const body = (ids, extra = {}) => ({ success: true, removed: ids.map((id) => ({ id, ids: [id], source: 'studio' })), notes: [], ...extra });

describe('removed pages stay removed when the node read fails ', () => {
  beforeEach(() => { resetRemovedPagesForTest(); localStorage.clear(); });

  it('an empty answer is not complete', () => {
    expect(parseRemovedPages(body([])).complete).toBe(false);
    expect(parseRemovedPages(body([A])).complete).toBe(true);
    expect(parseRemovedPages(body([A], { complete: false })).complete).toBe(false);
  });

  it('keeps the last complete list when the answer is empty or shorter', () => {
    const known = new Set([A, B]);
    const empty = mergeRemovedPages(parseRemovedPages(body([])), known, []);
    expect(empty.good).toBe(false);
    expect(isRemovedPage(empty.state, [A])).toBe(true);
    expect(isRemovedPage(empty.state, [B])).toBe(true);
    const short = mergeRemovedPages(parseRemovedPages(body([A])), known, []);
    expect(short.good).toBe(false);
    expect(isRemovedPage(short.state, [B])).toBe(true);
    const grown = mergeRemovedPages(parseRemovedPages(body([A, B, C])), known, []);
    expect(grown.good).toBe(true);
    expect(isRemovedPage(grown.state, [C])).toBe(true);
  });

  it('the build floor holds the old spent events and never an event that still holds KAS', () => {
    for (const p of ['89a69832', '59ba7302', '88219b50', 'cb983765', '36ecda6f', 'd7aa0e78', 'c4b82c01']) {
      expect(REMOVED_FLOOR.some((id) => id.startsWith(p))).toBe(true);
    }
    expect(REMOVED_FLOOR.some((id) => id.startsWith('a2539c34'))).toBe(false);
    const s = mergeRemovedPages(null, null).state;
    expect(isRemovedPage(s, [LIVE])).toBe(false);
    expect(isRemovedPage(s, [REMOVED_FLOOR[0]])).toBe(true);
  });

  it('fetch: a good answer is stored, a later empty answer does not bring pages back', async () => {
    const answers = [body([A, B]), body([])];
    globalThis.fetch = vi.fn(async () => ({ ok: true, json: async () => answers.shift() }));
    const first = await fetchRemovedPages();
    expect(isRemovedPage(first, [A])).toBe(true);
    expect(JSON.parse(localStorage.getItem('covex.removedPages.v2')).ids).toEqual(expect.arrayContaining([A, B]));
    resetRemovedPagesForTest(); // a new visit: memory gone, browser storage kept
    const second = await fetchRemovedPages();
    expect(second.partial).toBe(true);
    expect(isRemovedPage(second, [A])).toBe(true);
    expect(isRemovedPage(second, [B])).toBe(true);
    expect(isRemovedPage(second, [LIVE])).toBe(false);
  });

  it('fetch failure still applies the floor', async () => {
    globalThis.fetch = vi.fn(async () => { throw new Error('429'); });
    const s = await fetchRemovedPages();
    expect(isRemovedPage(s, [REMOVED_FLOOR[1]])).toBe(true);
  });

  it('an instance read with every followed coin spent looks unread', () => {
    expect(looksUnread({ instances: [{ unspent: false }, { unspent: false }] })).toBe(true);
    expect(looksUnread({ instances: [{ unspent: false }, { unspent: true }] })).toBe(false);
    expect(looksUnread({ instances: [] })).toBe(false);
    expect(looksUnread(null)).toBe(false);
  });
});

describe('a fully read server answer is authoritative', () => {
  beforeEach(() => { resetRemovedPagesForTest(); localStorage.clear(); vi.restoreAllMocks(); });

  it('a shorter complete + studio_complete answer replaces known; partial ones still merge', () => {
    const known = new Set([A, B, C]);
    const full = mergeRemovedPages(parseRemovedPages(body([A, B], { complete: true, studio_complete: true })), known, []);
    expect(full.good).toBe(true);
    expect(isRemovedPage(full.state, [C])).toBe(false);
    for (const extra of [{ complete: false }, { complete: true, studio_complete: false }, {}]) {
      const m = mergeRemovedPages(parseRemovedPages(body([A], extra)), known, []);
      expect(m.good).toBe(false);
      expect(isRemovedPage(m.state, [C])).toBe(true);
    }
    expect(mergeRemovedPages(parseRemovedPages(body([], { complete: true, studio_complete: true })), known, []).good).toBe(false);
    expect(isRemovedPage(mergeRemovedPages(null, known, []).state, [C])).toBe(true);
  });

  it('a Studio event briefly in the stored list comes back once the server reads it as live', async () => {
    localStorage.setItem('covex.removedPages.v2', JSON.stringify({ ids: [A, B, LIVE], at: 1 }));
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => body([A, B], { complete: true, studio_complete: true }) })));
    const s = await fetchRemovedPages();
    expect(isRemovedPage(s, [LIVE])).toBe(false);
    expect(JSON.parse(localStorage.getItem('covex.removedPages.v2')).ids).not.toContain(LIVE);
    vi.unstubAllGlobals();
  });
});
