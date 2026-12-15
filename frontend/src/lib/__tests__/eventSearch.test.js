import { describe, expect, it } from 'vitest';
import {
  BITCOIN_78000_TX,
  catalogIdsMatching,
  ETHEREUM_2600_TX,
  expandSearchQuery,
  isOutdatedSearchId,
  KASPA_ATH_TX,
  KASPA_CHESS_TX,
  KASPA_FOUR_CENTS_TX,
  kindStemsFromRows,
  LUCKY_KASPIAN_TX,
  mergeSearchRows,
  namedEventIdsFor,
  RAFFLE_KING_TX,
  rankSearchRows,
  rowMatchesSearch,
  searchResultGroups,
  standingHitsFor,
  STUDIO_PREFETCH_IDS,
  YEAR_GATE_TX,
} from '../eventSearch.js';
import { NIGHT_REVEAL_TX } from '../nightReveal.js';

describe('event search', () => {
  it('expands raffle into ticket words the list endpoint can OR', () => {
    const q = expandSearchQuery('raffle');
    expect(q.split('|')).toEqual(expect.arrayContaining(['raffle', 'ticket', 'king']));
    expect(q.split('|').length).toBeLessThanOrEqual(8);
  });

  it('maps simple visitor words onto published event ids', () => {
    expect(namedEventIdsFor('night')).toContain(NIGHT_REVEAL_TX);
    expect(namedEventIdsFor('raffle')).toEqual(expect.arrayContaining([RAFFLE_KING_TX, LUCKY_KASPIAN_TX]));
    expect(namedEventIdsFor('lucky')).toContain(LUCKY_KASPIAN_TX);
    expect(namedEventIdsFor('year')).toContain(YEAR_GATE_TX);
    expect(namedEventIdsFor('basketball')).toEqual([]);
    expect(namedEventIdsFor('chess')).not.toContain(KASPA_CHESS_TX);
    expect(standingHitsFor('chess')).toEqual(['standing-chess']);
    expect(standingHitsFor('tic tac toe')).toEqual(['standing-tictactoe']);
    expect(standingHitsFor('grid')).toEqual(['standing-tictactoe']);
    expect(isOutdatedSearchId(KASPA_CHESS_TX)).toBe(true);
    expect(STUDIO_PREFETCH_IDS).toEqual(expect.arrayContaining([
      LUCKY_KASPIAN_TX,
      RAFFLE_KING_TX,
      NIGHT_REVEAL_TX,
      YEAR_GATE_TX,
    ]));
  });

  it('matches a Studio catalog title the list row does not carry', () => {
    const catalog = { [NIGHT_REVEAL_TX]: { name: 'The Night Reveal', description: '' } };
    expect(catalogIdsMatching(catalog, 'night')).toEqual([NIGHT_REVEAL_TX]);
    expect(rowMatchesSearch({ tx_id: NIGHT_REVEAL_TX, covenant_type: 'p2sh-binary_oracle_select' }, catalog, 'reveal')).toBe(true);
  });

  it('treats a ticket board as a raffle even when the page is not named raffle', () => {
    const catalog = {
      abc: { name: 'Open seats', description: '', blocks: [{ type: 'TicketBoard' }] },
    };
    expect(rowMatchesSearch({ tx_id: 'abc', covenant_type: 'p2sh-silverscript' }, catalog, 'raffle')).toBe(true);
    expect(catalogIdsMatching(catalog, 'ticket')).toEqual(['abc']);
    expect(rowMatchesSearch({ tx_id: KASPA_CHESS_TX, description: 'Kaspa Chess — White' }, {}, 'chess')).toBe(false);
  });

  it('dedupes mixed api and catalog hits', () => {
    const a = { tx_id: `${RAFFLE_KING_TX}:0` };
    const b = { tx_id: RAFFLE_KING_TX };
    expect(mergeSearchRows([a], [b])).toHaveLength(1);
  });

  it('maps betting slang, a misspelling, and another language onto the outcome kinds', () => {
    for (const word of ['betting', 'bettting', 'apuestas', 'prediction market', '预测市场']) {
      const terms = expandSearchQuery(word).split('|');
      expect(terms).toEqual(expect.arrayContaining(['parimutuel_bid', 'binary_oracle_select']));
      expect(terms.length).toBeLessThanOrEqual(8);
      expect(terms.every((term) => /^[a-z0-9_-]+$/.test(term))).toBe(true);
    }
    expect(rowMatchesSearch({ tx_id: 'p', covenant_type: 'p2sh-parimutuel_bid' }, {}, 'apuestas')).toBe(true);
    expect(rowMatchesSearch({ tx_id: 'p', covenant_type: 'p2sh-parimutuel_bid' }, {}, 'bettting')).toBe(true);
    expect(rowMatchesSearch({ tx_id: 'lock', covenant_type: 'p2sh-timelock:10' }, {}, 'apuestas')).toBe(false);
  });

  it('maps sports and prices without matching every lock', () => {
    expect(standingHitsFor('sports')).toEqual(expect.arrayContaining(['standing-chess', 'standing-tictactoe']));
    expect(standingHitsFor('game')).toEqual(expect.arrayContaining(['standing-chess', 'standing-tictactoe']));
    expect(rowMatchesSearch({ tx_id: 'lock', covenant_type: 'p2sh-timelock:10' }, {}, 'sports')).toBe(false);
    expect(rowMatchesSearch({ tx_id: 'c', covenant_type: 'p2sh-chess_clock' }, {}, 'sports')).toBe(true);
    const prices = expandSearchQuery('prices').split('|');
    expect(prices).toEqual(expect.arrayContaining(['price', 'ath', 'binary_oracle_select']));
    expect(prices.length).toBeLessThanOrEqual(8);
    expect(expandSearchQuery('价格').split('|')).toEqual(expect.arrayContaining(['price']));
    expect(namedEventIdsFor('precio')).toEqual(expect.arrayContaining([
      KASPA_ATH_TX,
      KASPA_FOUR_CENTS_TX,
      ETHEREUM_2600_TX,
      BITCOIN_78000_TX,
    ]));
    expect(namedEventIdsFor('basketball')).toEqual([]);
  });

  it('picks up a kind it has never listed from the stem on a loaded row', () => {
    expect(kindStemsFromRows([{ covenant_type: 'p2sh-auction_house:3' }])).toEqual(
      expect.arrayContaining(['auction_house', 'auction']),
    );
    const terms = expandSearchQuery('aucton', ['auction_house']).split('|');
    expect(terms).toEqual(expect.arrayContaining(['auction']));
    expect(terms.length).toBeLessThanOrEqual(8);
    expect(rowMatchesSearch({ tx_id: 'new', covenant_type: 'p2sh-auction_house' }, {}, 'auction')).toBe(true);
    expect(rowMatchesSearch({ tx_id: 'new', covenant_type: 'p2sh-auction_house' }, {}, 'aucton')).toBe(true);
  });

  it('groups results by the human kind', () => {
    const groups = searchResultGroups([
      { tx_id: 'a', covenant_type: 'p2sh-chess_clock' },
      { tx_id: 'b', covenant_type: 'p2sh-parimutuel_bid' },
      { tx_id: 'c', covenant_type: 'p2sh-chess_clock:1' },
    ]);
    expect(groups.map((group) => group.label)).toEqual(['Chess Clock', 'Ticket refund']);
    expect(groups[0].rows).toHaveLength(2);
  });

  it('ranks a ticket board above an unrelated lock for raffle', () => {
    const catalog = {
      abc: { name: 'Open seats', blocks: [{ type: 'TicketBoard' }] },
      zzz: { name: 'Quiet vault', blocks: [] },
    };
    const ranked = rankSearchRows(
      [{ tx_id: 'zzz' }, { tx_id: 'abc' }],
      catalog,
      'raffle',
    );
    expect(ranked.map((row) => row.tx_id)).toEqual(['abc', 'zzz']);
  });
});
