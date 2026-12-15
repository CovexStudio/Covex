// owner t63u: Covex does not add FREE or price badges on Explore cards.
import { createElement as h } from 'react';
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { ExploreCardBadges } from '../ExploreCardFacts.jsx';
import SiteExploreCard from '../../sites/SiteExploreCard.jsx';
import { GameTemplateCard } from '../ExploreCovenantGames.jsx';

const here = dirname(fileURLToPath(import.meta.url));
const SRC = (rel) => readFileSync(join(here, rel), 'utf8');

describe('Explore cards have no Covex badges', () => {
  it('renders no FREE or price tags', () => {
    const html = renderToStaticMarkup(h(ExploreCardBadges, { tier: 'MAX', sompi: 270_000_000 }));
    expect(html).toBe('');
    expect(html).not.toContain('FREE');
    expect(html).not.toContain('Free');
    expect(html).not.toContain('KAS');
    expect(html).not.toContain('cx-xbadge');
  });

  it('leaves only the action on a chess template card', () => {
    const html = renderToStaticMarkup(h(MemoryRouter, null, h(GameTemplateCard, {
      game: { key: 'chess', title: 'Chess', creator_tier: 'FREE', waiting: [{ current_coin: { value_sompi: 270000000 } }], active: [], rules: [] },
    })));
    expect(html).toContain('Play now');
    expect(html).toContain('Chess');
    expect(html).not.toContain('cx-xbadge');
    expect(html).not.toContain('data-event-tier');
    expect(html).not.toContain('data-event-chrome="tvl"');
    expect(html).not.toContain('2.7 KAS');
    expect(html).not.toContain('FREE');
  });

  it('leaves only the action on a covenant site card', () => {
    const html = renderToStaticMarkup(h(MemoryRouter, null, h(SiteExploreCard, {
      game: { key: 'tic_match', title: 'Tic tac toe', creator_tier: 'PRO', waiting: [], active: [] },
    })));
    expect(html).not.toContain('cx-xbadge');
    expect(html).not.toContain('data-event-tier');
    expect(html).not.toContain('data-event-chrome="tvl"');
  });

  it('drops the badge markup from the older card files', () => {
    for (const rel of ['../ExploreCovenantGames.jsx', '../../sites/SiteExploreCard.jsx', '../../sites/raffle/RaffleExploreCard.jsx']) {
      const src = SRC(rel);
      expect(src).not.toContain('ExploreCardBadges');
      expect(src).not.toContain('cx-xbadge');
    }
  });
});
