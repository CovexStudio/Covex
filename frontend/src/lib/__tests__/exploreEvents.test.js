import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { isRemovedPage, mergeRemovedPages, parseRemovedPages } from '../removedPages.js';
import { REMOVED_FLOOR } from '../removedPagesFloor.js';
import { exploreEventIds, exploreEventListed, listedPageId } from '../exploreEvents.js';

const A = '092e63d24b0823859d9abadeb3ff7a03f064b0c3d848ae7df8e98caff6215fbf';
const B = '27e3f6e4608125e798726322052a49ccbbc1d84d140ff3ef266269ae9b1ffec0';

describe('Explore v4 reads GET /api/explore/events', () => {
  it('collects bare tx ids from the server allowlist', () => {
    const ids = exploreEventIds({ success: true, events: [{ tx_id: `${A}:0` }, { tx_id: B.toUpperCase() }, { tx_id: 'nope' }] });
    expect([...ids].sort()).toEqual([A, B].sort());
    expect(exploreEventListed(ids, A)).toBe(true);
    expect(exploreEventListed(ids, `${B}:0`)).toBe(true);
    expect(exploreEventListed(ids, 'f'.repeat(64))).toBe(false);
  });
  it('lists nothing when the endpoint did not answer', () => {
    expect(exploreEventIds(null)).toBe(null);
    expect(exploreEventIds({ success: false })).toBe(null);
    expect(exploreEventListed(null, A)).toBe(false);
  });
  it('asks for a fresh answer and keeps no browser copy', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'exploreEvents.js'), 'utf8');
    expect(src).toContain("apiUrl('/explore/events')");
    expect(src).toContain("cache: 'no-store'");
    expect(src).not.toMatch(/localStorage\.|sessionStorage\./);
  });
  it('Explore gates covenant cards on the list and waits for every read', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', '..', 'pages', 'Explorer.jsx'), 'utf8');
    expect(src).toContain('useExploreEvents()');
    expect(src).toContain('exploreEventListed(exploreEvents.ids, item.covenant?.tx_id)');
    expect(src).toMatch(/cardsAnswered = [^;]*!templatesLoading[^;]*!exploreEvents\.loading/);
  });
});

describe('Explore output identity', () => {
  const events = (...rows) => exploreEventIds({success:true, network:'mainnet', events:rows});

  it('keeps explicit nonzero siblings isolated and never follows a successor as a listing ID', () => {
    const ids = events({tx_id:A.toUpperCase()+':7', outpoint_index:7, current_coin:{tx_id:B,outpoint_index:2}});
    expect(exploreEventListed(ids,A+':7')).toBe(true);
    for (const candidate of [A,A+':0',A+':8',B,B+':2']) expect(exploreEventListed(ids,candidate)).toBe(false);
  });

  it('binds a legacy bare reference only to its proven output', () => {
    const ids = events({tx_id:A, outpoint_index:7}, {tx_id:B});
    expect(exploreEventListed(ids,A)).toBe(true);
    expect(exploreEventListed(ids,A+':7')).toBe(true);
    expect(exploreEventListed(ids,A+':0')).toBe(false);
    expect(exploreEventListed(ids,A+':8')).toBe(false);
    expect(exploreEventListed(ids,B+':0')).toBe(true);
    expect(exploreEventListed(ids,B+':7')).toBe(false);
    const siblings = events({tx_id:A+':7'}, {tx_id:A+':8'});
    expect(exploreEventListed(siblings,A+':7')).toBe(true);
    expect(exploreEventListed(siblings,A+':8')).toBe(true);
    expect(exploreEventListed(siblings,A)).toBe(false);
  });

  it('checks a proven bare alias against its own removal, even when output zero is in the floor', () => {
    const tx = REMOVED_FLOOR[0];
    const ids = events({tx_id:tx, outpoint_index:7});
    const key = listedPageId(ids,tx);
    expect(key).toBe(tx+':7');
    expect(isRemovedPage(mergeRemovedPages(null,null).state,key)).toBe(false);
    const fresh = parseRemovedPages({ removed:[{ids:[key]}] });
    expect(isRemovedPage(mergeRemovedPages(fresh,null).state,key)).toBe(true);
    const conflicts = events({tx_id:tx,outpoint_index:7},{tx_id:tx,outpoint_index:8});
    expect(listedPageId(conflicts,tx)).toBeNull();
    expect(exploreEventListed(conflicts,tx+':7')).toBe(true);
    expect(exploreEventListed(conflicts,tx+':8')).toBe(true);
  });

  it('rejects conflicting, malformed and off-network evidence without inventing output zero', () => {
    for (const row of [
      {tx_id:A+':7', outpoint_index:8}, {tx_id:A+':0', outpoint_index:7},
      {tx_id:A, outpoint_index:null}, {tx_id:A, outpoint_index:false},
      {tx_id:A, outpoint_index:4294967296}, {tx_id:[A]}, {tx_id:A, network:'testnet'},
      ...[':',':-1',':07',':00',':1:2',':1e2',':1.5',':4294967296'].map(suffix=>({tx_id:A+suffix})),
    ]) expect([...events(row)]).toEqual([]);
    expect(exploreEventIds({network:'testnet',events:[{tx_id:A}]})).toBeNull();
    expect(exploreEventListed(events({tx_id:A}),A+':garbage')).toBe(false);
    expect(exploreEventListed(events({tx_id:A+':4294967295'}),A+':4294967295')).toBe(true);
  });
});
