import { describe, it, expect } from 'vitest';
import { blankFeed, feedProblem, feedsProblem, feedsToAttesters, attestersToFeeds, readingSnippet, readingParts, feedSummary, signerLabel } from '../oracleFeed.js';
import { normalizeAttesters } from '../attest.js';

const K = (n) => String(n).repeat(64);
const GOOD_KEY = '79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798';
const feed = (over = {}) => ({ ...blankFeed(), name: 'price', what: 'A price in cents', sourceUrl: 'https://data.example.org/price.json', itemsPath: 'rows', every: 60, signers: [{ key: GOOD_KEY, source: '', signaturePath: '' }], ...over });
const three = () => feed({ threshold: 2, signers: [{ key: GOOD_KEY, source: '', signaturePath: '' }, { key: K(2), source: '', signaturePath: 'sig_b' }, { key: K(3), source: 'https://other.example.org/p.json', signaturePath: '' }] });

describe('oracle feed as a normal project part', () => {
  it('accepts a freeform feed and refuses a bad one in plain words', () => {
    expect(feedProblem(feed())).toBe('');
    expect(feedProblem(feed({ name: 'Price!' }))).toMatch(/Name the feed/);
    expect(feedProblem(feed({ signers: [] }))).toMatch(/at least one signer/);
    expect(feedProblem(feed({ signers: [{ key: 'zz', source: '', signaturePath: '' }] }))).toMatch(/64 hex/);
    expect(feedProblem(feed({ threshold: 2 }))).toMatch(/from 1 to 1/);
    expect(feedProblem(feed({ sourceUrl: 'http://x.example.org' }))).toMatch(/https/);
    expect(feedProblem(feed({ every: 0.5 }))).toMatch(/seconds/);
    expect(feedProblem(feed({ every: '' }))).toBe('');
    expect(feedProblem(feed({ hash: 'md5' }))).toMatch(/blake2b256 or sha256/);
    expect(feedProblem(three())).toBe('');
  });

  it('counts signer keys across all feeds and wants unique names', () => {
    expect(feedsProblem([feed(), feed()])).toMatch(/Two feeds are named price/);
    const many = (name) => feed({ name, threshold: 1, signers: Array.from({ length: 5 }, (_, i) => ({ key: K(i + 4), source: '', signaturePath: '' })) });
    expect(feedsProblem([many('a'), many('b')])).toMatch(/at most 8 signer keys/);
    expect(feedsProblem([feed(), three().name && { ...three(), name: 'other' }])).toBe('');
  });

  it('writes one declared attester per signer and the record accepts them', () => {
    const list = feedsToAttesters([three()]);
    expect(list.map((a) => a.label)).toEqual(['price-1', 'price-2', 'price-3']);
    expect(list[1].signature_field).toBe('sig_b');
    expect(list[2].source_url).toBe('https://other.example.org/p.json');
    expect(list[0].format).toBe('A price in cents (feed price, signer 1 of 3, 2 needed, every 60 s)');
    expect(() => normalizeAttesters(list)).not.toThrow();
    expect(feedsToAttesters([feed()])[0].label).toBe('price');
  });

  it('round trips through the record, and an older attester becomes a one signer feed', () => {
    const f = three();
    const back = attestersToFeeds(normalizeAttesters(feedsToAttesters([f])));
    expect(back).toHaveLength(1);
    expect(back[0]).toMatchObject({ name: 'price', what: 'A price in cents', threshold: 2, every: 60, itemsPath: 'rows' });
    expect(back[0].signers).toEqual([{ key: GOOD_KEY, source: '', signaturePath: '' }, { key: K(2), source: '', signaturePath: 'sig_b' }, { key: K(3), source: 'https://other.example.org/p.json', signaturePath: '' }]);
    const old = attestersToFeeds([{ label: 'signer-1', pubkey: K(5), hash: 'sha256', source_url: 'https://data.example.org/a.json', items_path: '', message_field: 'message', signature_field: 'signature', prefix: 'x:', separator: '', format: 'Round results' }]);
    expect(old[0]).toMatchObject({ name: 'signer-1', what: 'Round results', hash: 'sha256', prefix: 'x:', threshold: 1, every: '' });
    expect(feedsToAttesters(old)[0]).toMatchObject({ label: 'signer-1', pubkey: K(5), prefix: 'x:' });
  });

  it('keeps batch proof settings with the feed', () => {
    const f = feed({ batchOn: true, batch: { proof_field: 'p', index_field: 'n', root_field: 'r', root_signature_field: 'rs', leaf_tag: '00', node_tag: '01', root_signed_as: 'hash' } });
    const a = feedsToAttesters([f]);
    expect(a[0].batch.root_signed_as).toBe('hash');
    expect(attestersToFeeds(a)[0]).toMatchObject({ batchOn: true });
    expect(attestersToFeeds(a)[0].batch.proof_field).toBe('p');
  });

  it('gives the lines that read the feed, to put into your own contract, never a whole contract', () => {
    const one = readingSnippet(feed());
    expect(one).toContain('// Add to your constructor: byte[32] price_key1');
    expect(one).toContain('require(checkMsgSig(price_sig1, blake2b(price_msg), pubkey(price_key1)));');
    expect(one).not.toMatch(/pragma|^\s*contract\s/m);
    const q = readingSnippet(three());
    expect(q).toContain('int price_agreed = 0;');
    expect(q).toContain('require(price_agreed >= 2);');
    expect(q.match(/checkMsgSig/g)).toHaveLength(3);
    const all = readingSnippet({ ...three(), threshold: 3, hash: 'sha256' });
    expect(all).not.toContain('agreed');
    expect(all).toContain('sha256(price_msg)');
    expect(all.match(/^require\(/gm)).toHaveLength(3);
    expect(readingParts(three()).entry).toEqual(['byte[] price_msg', 'datasig price_sig1', 'datasig price_sig2', 'datasig price_sig3']);
  });

  it('has plain labels and a summary', () => {
    expect(signerLabel(three(), 1)).toBe('price-2');
    expect(feedSummary(three())).toBe('price: 2 of 3 signers, updates every 60 s');
    expect(feedSummary(feed({ every: '' }))).toBe('price: 1 of 1 signer, no fixed schedule');
  });
});
