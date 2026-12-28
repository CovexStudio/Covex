import { expect, it, vi } from 'vitest';

// Keep the public directory independent of construction and spending code.
vi.mock('../covenantGames.js', () => { throw new Error('Loaded game creation in the directory'); });
vi.mock('../covexGames.js', () => { throw new Error('Loaded game moves in the directory'); });
vi.mock('../submitCovenantSpend.js', () => { throw new Error('Loaded game submission in the directory'); });

it('can load the public game cards and their formatting without the game runner', async () => {
  const kinds = await import('../../sites/siteKinds.js');
  const facts = await import('../../components/ExploreCardFacts.jsx');
  const site = await import('../../sites/SiteExploreCard.jsx');
  const raffle = await import('../../sites/raffle/raffleMath.js');
  expect(typeof kinds.kindLabel).toBe('function');
  expect(typeof facts.creatorTierLabel).toBe('function');
  expect(typeof site.default).toBe('function');
  expect(Object.keys(raffle).length).toBeGreaterThan(0);
});
