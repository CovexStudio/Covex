import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { CovenantCard, hasStudioUI } from '../../pages/Explorer.jsx';
import { clearCreatorCache, resolveCreators, rowCreator } from '../creatorResolve.js';
import { loadCreatorSitePreview } from '../creatorSitePreview.js';
import { exploreEventIds, listedPageId } from '../exploreEvents.js';
import { matchesExploreId } from '../explorePageKey.js';
import { indexEvents, selectEvents, mergeListingRows, listingPage } from '../eventDiscovery.js';
import { buildReviewedEventIndex, eventForCovenant } from '../eventLifecycle.js';
import { uniqueExploreRows } from '../eventOrder.js';
import { mergeSearchRows, rowMatchesSearch, scoreSearchRow } from '../eventSearch.js';
import { exploreCardHits } from '../exploreCardSearch.js';
import { liveReadingWithFollow } from '../liveP2shFollow.js';
import { readStudioConfigByAlias, studioConfigIds, studioConfigAliases } from '../studioConfigAlias.js';

const tx = 'ab'.repeat(32);
const other = 'cd'.repeat(32);
const zero = { tx_id:tx, network:'mainnet' };
const seven = { ...zero, tx_id:tx+':7' };
const seventy = { ...zero, tx_id:tx+':70' };
const legacy = { ...zero, outpoint_index:7, current_coin:{ tx_id:other, outpoint_index:0 } };
const card = covenant => ({ kind:'covenant', covenant });
const catalog = { [tx]:{ name:'Evergreen' }, [seven.tx_id]:{ name:'Pavilion' } };

describe('Explore cards from one transaction', () => {
  it('preserves independent siblings and the first matching row across paid, local and indexed sources', () => {
    const aliases = [{ ...zero, tx_id:tx.toUpperCase()+':0' }, legacy];
    expect(mergeSearchRows([zero, seven], aliases, [seventy])).toEqual([zero, seven, seventy]);
    expect(mergeSearchRows([legacy], [zero, seven, seventy])).toEqual([legacy, zero, seventy]);
    expect(mergeListingRows([legacy], [zero, seven, seventy])).toEqual([legacy, zero, seventy]);
    expect(uniqueExploreRows([card(zero), card(legacy), card(seven), card(seventy)]))
      .toEqual([card(zero), card(legacy), card(seventy)]);
  });

  it('never promotes a malformed, contradictory or off-network row over an exact match', () => {
    const bad = [{ tx_id:tx+':07' }, { tx_id:tx+':4294967296' }, { ...seven, outpoint_index:8 },
      { ...legacy, outpoint_index:'7' }, { ...legacy, outpoint_index:-1 }];
    for (const row of bad) expect(() => mergeListingRows([], [row])).toThrow();
    expect(mergeSearchRows([...bad, { ...seven, network:'testnet' }], [seven])).toEqual([seven]);
    const historic = { ...seven, network:'mainnet-1' };
    expect(listingPage({covenants:[historic],total:1},0,1,'mainnet').rows).toEqual([historic]);
    expect(mergeSearchRows([historic])).toEqual([historic]);
    const allowed = exploreEventIds({events:[historic]});
    expect(listedPageId(allowed, seven.tx_id)).toBe(seven.tx_id);
    expect(listedPageId(allowed, tx)).toBeNull();
  });

  it('never borrows a sibling title, keyword score, signed page or hidden market status', () => {
    expect(rowMatchesSearch(seven, catalog, 'Pavilion')).toBe(true);
    expect(rowMatchesSearch(legacy, catalog, 'Pavilion')).toBe(true);
    expect(rowMatchesSearch(seven, catalog, 'Evergreen')).toBe(false);
    expect(scoreSearchRow(seven, catalog, 'Pavilion')).toBeGreaterThan(scoreSearchRow(zero, catalog, 'Pavilion'));
    expect(hasStudioUI(seven, { [tx]:catalog[tx] })).toBe(false);
    expect(hasStudioUI(seven, { [seven.tx_id]:catalog[seven.tx_id] })).toBe(true);
    expect(hasStudioUI(legacy, { [seven.tx_id]:catalog[seven.tx_id] })).toBe(true);
    expect(hasStudioUI(seven, { ...catalog, [other]:{ theme:{ market:{ no_txid:tx } } } })).toBe(true);
    expect(hasStudioUI(seven, { ...catalog, [other]:{ theme:{ market:{ no_txid:seven.tx_id } } } })).toBe(false);
  });

  it('renders independent public card labels and links for siblings sharing a transaction', () => {
    const render = covenant => renderToStaticMarkup(<MemoryRouter>
      <CovenantCard covenant={covenant} catalog={catalog} featured />
    </MemoryRouter>);
    const first = render(zero);
    const second = render(seven);
    expect(first).toContain('Evergreen');
    expect(first).not.toContain('Pavilion');
    expect(second).toContain('Pavilion');
    expect(second).not.toContain('Evergreen');
    expect(first).toContain('/covenant/'+tx+'"');
    expect(second).toContain('/covenant/'+tx+'%3A7"');
  });

  it('tries only the exact terminal configuration for nonzero outputs and both compatible forms for zero', async () => {
    const empty = { success:true, revision:0, config:{} };
    const published = { success:true, revision:1, config:catalog[tx] };
    const asked = [];
    const got = await readStudioConfigByAlias(seven.tx_id, async path => {
      asked.push(path);
      return path.endsWith('%3A7') ? empty : published;
    });
    expect(got).toBe(empty);
    expect(asked).toEqual(['/terminal-config/'+tx+'%3A7']);
    expect(studioConfigIds(tx+':0')).toEqual([tx+':0',tx]);
    expect(studioConfigIds(tx+':07')).toEqual([]);
  });

  it('keeps hex-prefix discovery but matches explicit output references exactly, even after fallback', () => {
    const cards = [card(zero),card(seven),card(seventy)];
    expect(exploreCardHits(cards, tx.slice(0,8))).toEqual(cards);
    expect(exploreCardHits(cards, tx.slice(0,8), {}, new Set([tx]))).toEqual(cards.slice(1));
    expect(exploreCardHits(cards, tx+':0')).toEqual([cards[0]]);
    expect(exploreCardHits(cards, '0x'+seven.tx_id.toUpperCase())).toEqual([cards[1]]);
    for (const suffix of [':07',':8',':700',':-1',':4294967296'])
      expect(exploreCardHits(cards, tx+suffix)).toEqual([]);
  });

  it('matches exact direct and fallback references without widening an unqualified deployment', () => {
    expect(matchesExploreId(legacy,tx)).toBe(true);
    expect(matchesExploreId(legacy,seven.tx_id)).toBe(true);
    expect(matchesExploreId(legacy,tx+':0')).toBe(false);
    expect(matchesExploreId(zero,tx+':0')).toBe(true);
    expect(matchesExploreId(seven,tx)).toBe(false);
    expect(matchesExploreId(seven,tx+':07')).toBe(false);
    expect(exploreCardHits([card(zero),card(seven)],tx)).toEqual([card(zero)]);
  });

  it('matches the same explicit creator-event root in both search surfaces', () => {
    const event = (id,index) => ({ kind:'creator_event',project:{id,record:{roots:[{txid:tx,index}]}} });
    const first = event(other,7), next = event('ef'.repeat(32),70);
    const cards = [first,next];
    for (const [query,want] of [[seven.tx_id,[first]],[seventy.tx_id,[next]],[tx+':0',[]],[tx+':07',[]]]) {
      expect(exploreCardHits(cards,query)).toEqual(want);
      expect(selectEvents(indexEvents(cards),{query}).map(x=>x.row)).toEqual(want);
    }
  });

  it('only uses a stored bare configuration for the uniquely proven origin', () => {
    const known = studioConfigAliases([legacy,seven]);
    expect(studioConfigIds(seven.tx_id,known)).toEqual([seven.tx_id,tx]);
    expect(studioConfigIds(tx+':0',known)).toEqual([tx+':0']);
    expect(studioConfigIds(seventy.tx_id,known)).toEqual([seventy.tx_id]);
    const conflict = studioConfigAliases([legacy,{...zero,outpoint_index:70}]);
    expect(studioConfigIds(seven.tx_id,conflict)).toEqual([seven.tx_id]);
    expect(studioConfigIds(tx+':0',conflict)).toEqual([tx+':0']);
  });

  it('keeps creator resolution separate and discards a detail naming another output', async () => {
    clearCreatorCache();
    try {
      const rows = [zero, seven, seventy];
      const requested = [];
      await resolveCreators(rows, async id => {
        requested.push(id);
        return {tx_id:id === seventy.tx_id ? tx : id, creator_addr:'owner-'+id};
      });
      expect(requested).toEqual([tx,seven.tx_id,seventy.tx_id]);
      expect(rowCreator(legacy)).toBe('owner-'+seven.tx_id);
      expect(rowCreator(zero)).toBe('owner-'+tx);
      expect(rowCreator(seventy)).toBeNull();
    } finally { clearCreatorCache(); }
  });

  it('will not preview a different page from either a mismatching detail or a bare HTML fallback', async () => {
    const html = '<article>Other output</article>';
    const mismatch = await loadCreatorSitePreview(seven.tx_id, {
      request:async () => ({covenant:{ ...zero, custom_ui_source:'creator', custom_ui_html:html }})
    });
    expect(mismatch.doc).toBeNull();
    const paths = [];
    const got = await loadCreatorSitePreview(seven.tx_id, { request:async path => {
      paths.push(path);
      if (path.includes('/covenants/')) return {covenant:seven};
      return {ui_html:path.endsWith('%3A7')?'<article>Own output</article>':html};
    } });
    expect(paths).toHaveLength(2);
    expect(paths.every(path=>path.endsWith('%3A7'))).toBe(true);
    expect(got.doc?.html).toContain('Own output');
  });

  it('uses the exact publication projection without routing to another market or a successor', () => {
    const event = id => ({ event_id:id, event_lifecycle:'open', publication_section:'active' });
    const index = buildReviewedEventIndex([
      {covenant_tx_ids:[tx],event:event('first')},
      {covenant_tx_ids:[seven.tx_id],event:event('second')},
    ]);
    expect(eventForCovenant(zero,index)?.event_id).toBe('first');
    expect(eventForCovenant(seven,index)?.event_id).toBe('second');
    expect(eventForCovenant(legacy,index)?.event_id).toBe('second');
    expect(eventForCovenant(seventy,index)).toBeNull();
    expect(eventForCovenant({event_id:'first'},index)?.event_id).toBe('first');
  });

  it('uses each origin’s own continuation even if multiple successors share a transaction', () => {
    const follows = {
      [tx]:{txId:other,index:1,kas:21},
      [seven.tx_id]:{txId:other,index:2,kas:35},
    };
    expect(liveReadingWithFollow(zero, {}, follows)?.kas).toBe(21);
    expect(liveReadingWithFollow(seven, {}, follows)?.kas).toBe(35);
    expect(liveReadingWithFollow(legacy, {}, follows)?.kas).toBe(35);
    const exact = { [seven.tx_id]:{ amountSompi:3500000001n, kas:35 } };
    expect(liveReadingWithFollow(seven, {}, exact)?.sompi).toBe(3500000001);
    expect(liveReadingWithFollow(seventy, {}, follows)).toBeUndefined();
    expect(liveReadingWithFollow({...seven,outpoint_index:0}, {}, follows)).toBeUndefined();
  });
});
