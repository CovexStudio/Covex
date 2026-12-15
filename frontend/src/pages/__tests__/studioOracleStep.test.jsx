import { describe, it, expect } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import StudioOracleFeeds from '../StudioOracleFeeds.jsx';
import { blankFeed } from '../../lib/platform/oracleFeed.js';

const K = (n) => String(n).repeat(64);
const noop = () => {};
const done = (over = {}) => ({ ...blankFeed(), name: 'price', what: 'A price', every: 60, threshold: 2, signers: [1, 2, 3].map((n) => ({ key: K(n), source: '', signaturePath: '' })), ...over });
const html = (feeds) => renderToStaticMarkup(<StudioOracleFeeds feeds={feeds} setFeeds={noop} />);

describe('Oracle feeds step', () => {
  it('starts with one plain button and fills nothing in', () => {
    const h = html([]);
    expect(h).toContain('Add an oracle feed');
    expect(h).not.toContain('sp-feed"');
  });

  it('shows every freeform field of a feed, with no preset value', () => {
    const h = html([blankFeed()]);
    for (const s of ['Feed name', 'What is attested, in plain words', 'Where it is published', 'How often it updates, in seconds', 'Path to the items', 'Message path in an item', 'Signature path in an item', 'Hash the signers sign', 'Message prefix', 'Field separator', 'Signer keys (1)', 'Add a signer key', 'Add another oracle feed']) expect(h).toContain(s);
    expect(h).toContain('data-feed-problem');
    expect(h).toContain('Name the feed');
    expect(h).toContain('data-feed-snippet="waiting"');
  });

  it('shows how many must agree and the lines that read it once the feed is complete', () => {
    const h = html([done()]);
    expect(h).toContain('How many signers must agree');
    expect(h).toContain('price: 2 of 3 signers, updates every 60 s.');
    expect(h).toContain('data-feed-snippet="ready"');
    expect(h).toContain('require(price_agreed &gt;= 2);');
    expect(h).toContain('Covex.oracle.read(&#x27;price&#x27;)');
    expect(h).not.toContain('data-feed-problem');
  });

  it('stops offering signers at the shared limit', () => {
    const eight = done({ threshold: 3, signers: Array.from({ length: 8 }, (_, i) => ({ key: K(i + 1), source: '', signaturePath: '' })) });
    const h = html([eight]);
    expect(h).not.toContain('Add a signer key');
    expect(h).toContain('at most 8 signer keys in all');
  });
});

describe('Deploy flow wiring for oracle feeds', () => {
  const src = readFileSync(join(process.cwd(), 'src/pages/StudioPublish.jsx'), 'utf8');
  it('keeps oracle feeds out of the main steps, in the Optional area, and takes the list out of Details', () => {
    expect(src).toMatch(/\{ id: 'covenant', label: 'Covenant' \},\s*\{ id: 'coins', label: 'Coins' \},\s*\{ id: 'ui', label: 'Interface' \}/);
    expect(src).toContain('<Fold id="sp-oracles" title="Oracle feeds"');
    expect(src).toContain('<StudioOracleFeeds feeds={feeds} setFeeds={setFeeds} />');
    expect(src).not.toContain('Attesters your contracts trust');
    expect(src).not.toContain('Add an attester');
  });
  it('saves the feeds into the same record field and loads an existing project into feeds', () => {
    expect(src).toContain('attesters: feedsToAttesters(feeds)');
    expect(src).toContain('setFeeds(attestersToFeeds(flow.meta.attesters))');
    expect(src).toContain('feedsProblem(feeds)');
  });
});
