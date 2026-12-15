import { describe, it, expect } from 'vitest';
import { exploreCardHits, exploreCardMatches, exploreCardText } from '../exploreCardSearch.js';

const tpl = (key, title) => ({ kind: 'event_template', game: { key, title } });
const ev = (name, summary = '') => ({ kind: 'creator_event', project: { id: 'a'.repeat(64), record: { name, summary, kind: { title: 'Prediction market' } } } });
const cov = (tx, name) => ({ kind: 'covenant', covenant: { tx_id: tx, name } });
const items = [
  tpl('chess', 'Chess 10 min'),
  tpl('chess', 'Chess 30 min'),
  { kind: 'event_template', game: { key: 'raffle', title: 'New Years Raffle' } },
  ev('KAS price on Jan 1, 2027', 'Above or below a five cent line'),
  cov('b'.repeat(64) + ':0', 'Vault page'),
];

describe('Explore keyword search over the shown cards', () => {
  it('finds chess, raffle and price among the cards that are on the page', () => {
    expect(exploreCardHits(items, 'chess').map((i) => i.game.title)).toEqual(['Chess 10 min', 'Chess 30 min']);
    expect(exploreCardHits(items, 'raffle')).toHaveLength(1);
    expect(exploreCardHits(items, 'Price')).toHaveLength(1);
  });
  it('reads the kind and the description, and needs every typed word', () => {
    expect(exploreCardHits(items, 'prediction market')).toHaveLength(1);
    expect(exploreCardHits(items, 'five cent')).toHaveLength(1);
    expect(exploreCardHits(items, 'chess raffle')).toHaveLength(0);
    expect(exploreCardHits(items, 'zebra')).toHaveLength(0);
    expect(exploreCardHits(items, '   ')).toHaveLength(0);
  });
  it('matches a template by its kind label and site words, not only the title', () => {
    expect(exploreCardMatches({ kind: 'event_template', game: { key: 'price_event', title: 'Higher or lower' } }, 'price')).toBe(true);
    expect(exploreCardText({ kind: 'event_template', game: { key: 'tic_match', title: 'Tic tac toe match' } })).toContain('tic match');
  });
  it('covenant cards use the supplied name and description and skip ids already listed', () => {
    const helpers = { nameOf: (c) => c.name, descriptionOf: () => 'timelock vault' };
    expect(exploreCardHits(items, 'timelock', helpers)).toHaveLength(1);
    expect(exploreCardHits(items, 'timelock', helpers, new Set(['b'.repeat(64)]))).toHaveLength(0);
  });
  it('adds no standing list: it only reads the rows it is given', () => {
    expect(exploreCardHits([], 'chess')).toEqual([]);
    expect(exploreCardHits(null, 'chess')).toEqual([]);
  });
});

describe('Explorer wiring', () => {
  it('searches the shown cards and still has no standing list', async () => {
    const { readFileSync } = await import('node:fs');
    const src = readFileSync(new URL('../../pages/Explorer.jsx', import.meta.url), 'utf8');
    expect(src).toContain("from '../lib/exploreCardSearch.js'");
    expect(src).toContain('exploreCardHits(\n      publicEvents,');
    expect(src).toContain('const standing = [];');
    expect(src).toMatch(/searchError && !searchLoading && searchCardHits\.length === 0/);
  });
});
