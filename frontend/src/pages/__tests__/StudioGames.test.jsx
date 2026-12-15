import { describe, it, expect, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

vi.mock('../../components/WalletContext', () => ({ useWallet: () => ({ address: '' }) }));
import StudioGames from '../StudioGames.jsx';

const at = (path) => renderToStaticMarkup(
  <MemoryRouter initialEntries={[path]}>
    <Routes>
      <Route path="/" element={<div data-explore="">Explore</div>} />
      <Route path="/studio/games" element={<StudioGames />} />
      <Route path="/studio/games/:kind" element={<StudioGames />} />
    </Routes>
  </MemoryRouter>,
);

describe('Studio games picker is removed (owner t80u)', () => {
  it('the list page redirects to Studio and does not render a Start a game picker', () => {
    const html = at('/studio/games');
    expect(html).not.toContain('Start a game');
    expect(html).not.toContain('data-studio-games="list"');
  });

  it('a kind page has Back to Explore and no breadcrumb back to the list', () => {
    const html = at('/studio/games/tic_match');
    expect(html).toContain('Back to Explore');
    expect(html).toContain('href="/"');
    expect(html).toContain('data-studio-games="tic_match"');
    expect(html).not.toContain('href="/studio/games"');
    expect(html).not.toContain('aria-label="Breadcrumb"');
    expect(html).not.toMatch(/Covex pays/i);
  });
});
