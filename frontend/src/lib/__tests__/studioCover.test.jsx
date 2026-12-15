import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import {
  COVER_ARTS, COVER_LAYOUTS, coverBlockOf, coverFactsFromLive, coverFactsFromRow, coverProgress,
  filledRings, sealGeometry, RING_COUNT,
} from '../studioCover.jsx';
import { STUDIO_TOOL_IDS, STUDIO_TOOL_ROWS, studioFaceStyle, studioTokenStyle, studioToolComponents } from '../studioTools.jsx';
import { cardCoverOf } from '../eventBoard.js';
import { designedEventSite } from '../eventOrder.js';
import EventStudioCard from '../../components/EventStudioCard.jsx';

const KEY = 'f695a896ebc05babb26263c282bbb8d726c0e5418fa77298d709773145e5caeb';
const HASH = '7e21adf9b7d2813799d29e47028ced5be9d84708ac99d6e03e04d8ca1f66662a';
const R = {
  key: `20${KEY}ac`,
  score: `04154dc723b020${KEY}ac`,
  age: `02100eb120${KEY}ac`,
  secret: `aa20${HASH}8820${KEY}ac`,
};
const live = (redeem, extra = {}) => ({
  redeem_script_hex: redeem,
  tip_daa: 600240000,
  utxo_daa: 600229588,
  page_locks: [{ amount_kas: 1, address: 'kaspa:pzexample', script_hash: 'ab'.repeat(32) }],
  ...extra,
});
const render = (props, l) => renderToStaticMarkup(studioToolComponents().CoinCover.render({ ...props, puck: { metadata: { live: l } } }));

describe('Coin cover tool', () => {
  it('is a Studio tool a creator places, in the Media group', () => {
    expect(STUDIO_TOOL_IDS).toContain('CoinCover');
    const row = STUDIO_TOOL_ROWS.find((r) => r.id === 'CoinCover');
    expect(row.category).toBe('Media');
    expect(COVER_ARTS).toEqual(['seal', 'ledger', 'rings', 'cipher', 'needle', 'digits', 'board', 'marks', 'pair']);
    expect(COVER_LAYOUTS).toEqual(['split', 'band', 'column', 'overlay']);
  });

  it('reads its facts from the coin, not from the page text', () => {
    const s = coverFactsFromLive(live(R.score));
    expect(s.score).toBe(600263957);
    expect(s.opensAt).toBe(600263957);
    expect(s.aged).toBe(600240000 - 600229588);
    const a = coverFactsFromLive(live(R.age));
    expect(a.age).toBe(3600);
    expect(a.opensAt).toBe(600229588 + 3600);
    const h = coverFactsFromLive(live(R.secret));
    expect(h.hash).toBe(HASH);
    expect(h.seed).toBe(KEY);
    const empty = coverFactsFromLive({});
    expect(empty.tip).toBeNull();
    expect(coverProgress(empty)).toBeNull();
    expect(filledRings(empty)).toBe(0);
  });

  it('fills the ledger and the rings from the live read only', () => {
    const s = coverFactsFromLive(live(R.score));
    expect(coverProgress(s)).toBeCloseTo((600240000 - 600229588) / (600263957 - 600229588), 6);
    expect(coverProgress(coverFactsFromLive(live(R.score, { tip_daa: 600300000 })))).toBe(1);
    expect(filledRings(coverFactsFromLive(live(R.age, { tip_daa: 600229588 + 1800 })))).toBe(RING_COUNT / 2);
    expect(filledRings(coverFactsFromLive(live(R.age)))).toBe(RING_COUNT);
  });

  it('engraves a different seal for a different key, and the same seal for the same key', () => {
    expect(sealGeometry(KEY)).toEqual(sealGeometry(KEY));
    expect(sealGeometry(KEY)).not.toEqual(sealGeometry(HASH));
  });

  it('renders every art and layout with the words the creator typed', () => {
    for (const art of COVER_ARTS) {
      for (const layout of COVER_LAYOUTS) {
        const html = render({ art, layout, kicker: 'Kept on Kaspa', title: 'Keepsake', lede: 'One coin.' }, live(R.secret));
        expect(html).toContain(`data-cover-art="${art}"`);
        expect(html).toContain(`data-cover-layout="${layout}"`);
        expect(html).toContain('Keepsake');
        expect(html).toContain('<svg');
        expect(html).not.toMatch(/[\u2013\u2014]/);
      }
    }
    expect(render({ art: 'ledger', layout: 'band', title: 'T' }, live(R.score))).toContain('600,263,957');
    expect(render({ art: 'cipher', layout: 'overlay', title: 'T' }, live(R.secret))).toContain('>7<');
  });

  it('draws no number it did not read', () => {
    const html = render({ art: 'ledger', layout: 'band', title: 'T' }, { page_locks: [] });
    expect(html).not.toMatch(/\d{3},\d{3}/);
    expect(html).not.toContain('NaN');
  });

  it('stops its motion when the visitor asks for less', () => {
    const css = readFileSync(new URL('../studioCover.css', import.meta.url), 'utf8');
    expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\)[^}]*animation: none !important/);
    expect(css).not.toMatch(/backdrop-filter|blur\(/);
  });
});

describe('page faces', () => {
  it('adds a face only when the page picked one', () => {
    expect(studioFaceStyle({})).toEqual({});
    expect(studioTokenStyle({})['--tok-head-font']).toBeUndefined();
    const t = studioTokenStyle({ headingFace: 'serif', bodyFace: 'mono' });
    expect(t['--tok-head-font']).toContain('Instrument Serif');
    expect(t['--tok-body-font']).toContain('JetBrains Mono');
    expect(studioTokenStyle({ headingFace: 'url(x)' })['--tok-head-font']).toBeUndefined();
  });

  it('self-hosts the serif face', () => {
    const css = readFileSync(new URL('../../fonts.css', import.meta.url), 'utf8');
    expect(css).toContain("font-family: 'Instrument Serif'");
    expect(css).toContain('url(/fonts/instrument-serif-400-latin.woff2)');
  });
});

describe('Explore card for a page that opens with a Coin cover', () => {
  const catalog = {
    name: 'Keepsake',
    description: '',
    blocks: [{ type: 'CoinCover', props: { art: 'seal', layout: 'split', kicker: 'Kept on Kaspa', title: 'Keepsake', lede: 'One coin under one key.' } }],
    root: { colorBackground: '#0E0B09', colorAccent: '#E8B26A', headingFace: 'serif' },
    visible: true,
  };
  const row = { tx_id: `${'2b'.repeat(32)}:0`, address: 'kaspa:pzexample', script_hash: 'cd'.repeat(32), block_daa_score: 600229588 };

  it('is a designed site when it has a human name, for any covenant', () => {
    expect(designedEventSite({ covenant: row, catalog, name: 'Keepsake' })).toBe(true);
    expect(coverBlockOf(catalog.blocks).art).toBe('seal');
    expect(coverBlockOf([{ type: 'Heading', props: {} }])).toBeNull();
  });

  it('draws the cover art in the page colours instead of a stock photograph', () => {
    const html = renderToStaticMarkup(
      <MemoryRouter>
        <EventStudioCard to="/covenant/x" name="Keepsake" hook="" status="" foot="1 KAS" catalog={catalog} cover={coverFactsFromRow(row, 600240000, 1)} />
      </MemoryRouter>,
    );
    expect(html).toContain('data-event-cover="1"');
    expect(html).toContain('data-cover-art="seal"');
    expect(html).toContain('One coin under one key.');
    expect(html).toContain('#0E0B09');
    expect(html).not.toContain('covenant.jpg');
  });

  it('keeps the plain card plain', () => {
    const html = renderToStaticMarkup(
      <MemoryRouter>
        <EventStudioCard to="/covenant/x" name="Keepsake" catalog={catalog} plain cover={coverFactsFromRow(row)} />
      </MemoryRouter>,
    );
    expect(html).not.toContain('data-event-cover');
  });

  it('draws the five event covers and keeps an unknown art as the seal', () => {
    const marks = {
      needle: ['A moving mark on a higher and lower line', 'cvx-cover-sway'],
      digits: ['Nearest cent, the last digit still moving', 'cvx-cover-digit-roll'],
      board: ['A chess board with one piece moving', 'cvx-cover-step'],
      marks: ['A tic tac toe grid filling in', 'cvx-cover-cell'],
      pair: ['Two coins, one waiting for a matching amount', 'cvx-cover-pulse'],
    };
    for (const art of Object.keys(marks)) {
      const page = {
        ...catalog,
        blocks: [{ type: 'CoinCover', props: { art, layout: 'split', kicker: 'Kept on Kaspa', title: 'Keepsake', lede: 'One coin under one key.' } }],
      };
      const html = renderToStaticMarkup(
        <MemoryRouter>
          <EventStudioCard to="/covenant/x" name="Keepsake" hook="" status="" foot="1 KAS" catalog={page} cover={coverFactsFromRow(row, 600240000, 1)} />
        </MemoryRouter>,
      );
      expect(html).toContain('data-cover-art="' + art + '"');
      expect(html).toContain(marks[art][0]);
      expect(html).toContain(marks[art][1]);
      expect(html).not.toContain('data-cover-art="seal"');
      expect(html).not.toMatch(/[\u2013\u2014]/);
    }
    const unknown = {
      ...catalog,
      blocks: [{ type: 'CoinCover', props: { art: 'photo', layout: 'split', title: 'Keepsake', lede: 'One coin under one key.' } }],
    };
    const fallen = renderToStaticMarkup(
      <MemoryRouter>
        <EventStudioCard to="/covenant/x" name="Keepsake" catalog={unknown} cover={coverFactsFromRow(row)} />
      </MemoryRouter>,
    );
    expect(fallen).toContain('data-cover-art="seal"');
    expect(fallen).toContain('Engraved seal drawn from the named key');
    expect(fallen).not.toContain('cvx-cover-sway');
  });

  it('draws the match list shape and lets a Coin cover win', () => {
    expect(cardCoverOf([{ type: 'Heading', props: {} }])).toBeNull();
    expect(cardCoverOf([{ type: 'MatchList', props: { shape: 'vault' } }])).toBeNull();
    expect(cardCoverOf([{ type: 'MatchList', props: { shape: 'price_line' } }])).toEqual({ art: 'needle', layout: 'split' });
    const both = [
      { type: 'MatchList', props: { shape: 'price_guess' } },
      { type: 'CoinCover', props: { art: 'seal', lede: 'One coin under one key.' } },
    ];
    expect(cardCoverOf(both).art).toBe('seal');
    const page = {
      name: 'Keepsake',
      description: 'One coin under one key.',
      blocks: [{ type: 'MatchList', props: { shape: 'price_guess', feeBps: '200' } }],
      root: { colorBackground: '#0E0B09' },
      visible: true,
    };
    const html = renderToStaticMarkup(
      <MemoryRouter>
        <EventStudioCard to="/covenant/x" name="Keepsake" hook="" status="" foot="1 KAS" catalog={page} />
      </MemoryRouter>,
    );
    expect(html).toContain('data-event-cover="1"');
    expect(html).toContain('data-cover-art="digits"');
    expect(html).toContain('Nearest cent, the last digit still moving');
    expect(html).not.toContain('covenant.jpg');
    expect(html).not.toMatch(/[\u2013\u2014]/);
    const kept = renderToStaticMarkup(
      <MemoryRouter>
        <EventStudioCard to="/covenant/x" name="Keepsake" catalog={{ ...page, blocks: both }} />
      </MemoryRouter>,
    );
    expect(kept).toContain('data-cover-art="seal"');
    expect(kept).not.toContain('Nearest cent, the last digit still moving');
    const bare = renderToStaticMarkup(
      <MemoryRouter>
        <EventStudioCard to="/covenant/x" name="Keepsake" catalog={{ ...page, blocks: [{ type: 'MatchList', props: { shape: 'vault' } }] }} />
      </MemoryRouter>,
    );
    expect(bare).not.toContain('data-event-cover');
    expect(bare).not.toContain('data-cover-art');
  });
});
