import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import ExploreReturn, { isEventRoute } from '../ExploreReturn.jsx';

const read = (rel) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');

function renderAt(path) {
  return renderToStaticMarkup(
    <MemoryRouter initialEntries={[path]}>
      <ExploreReturn />
    </MemoryRouter>,
  );
}

describe('Explore return is one product control', () => {
  it('treats every public event route as an event, and leaves the rest alone', () => {
    for (const path of [
      '/markets',
      '/markets/0e7b285c-7208-46b7-9916-12146d6e1e1e',
      '/covenant/6fedfc58cd64d7147af887cd481958bd3f97c4be5d4f0d965ac944936e2f3779',
      '/raffle',
      '/raffle-king',
      '/raffle/ten',
      '/chess',
      '/tictactoe',
      '/checkers',
      '/vault',
      '/switch',
      '/sealed',
      '/gift',
      '/agree',
      '/predict',
    ]) {
      expect(isEventRoute(path), path).toBe(true);
    }
    for (const path of [
      '/',
      '/covenant/abc/studio',
      '/covenant/abc/fix',
      '/embed/covenant/abc',
      '/sandbox',
      '/about',
      '/pricing',
      '/claim',
    ]) {
      expect(isEventRoute(path), path).toBe(false);
    }
  });

  it('renders the same Explore button on a market and on a lock room', () => {
    const market = renderAt('/markets/abc');
    const room = renderAt('/vault');
    const chess = renderAt('/chess');
    expect(market).toBe(room);
    expect(chess).toBe(market);
    expect(chess).not.toContain('aria-label="Hall"');
    expect(market).not.toContain('aria-label="Hall"');
    expect(market).toContain('aria-label="Back to Explore"');
    expect(market).toContain('href="/"');
    expect(market).toContain('z-[10000]');
    expect(market).toContain('min-h-12');
    expect(market).toContain('>Explore</');
    expect(market).not.toContain('Registry');
    expect(market).not.toContain('Return to Explorer');
  });

  it('renders nothing off an event route', () => {
    expect(renderAt('/pricing')).toBe('');
    expect(renderAt('/sandbox')).toBe('');
    expect(renderAt('/covenant/abc/studio')).toBe('');
  });

  it('is mounted once from the app shell, not authored inside each event', () => {
    const app = read('../../App.jsx');
    expect(app).toContain('<ExploreReturn headerHidden={siteMode} />');
    expect(app).not.toContain('<DetailsRail');
    expect(app.indexOf('<ExploreReturn headerHidden={siteMode} />')).toBeLessThan(app.indexOf('id="main-content"'));
    const bar = read('../ExploreReturn.jsx');
    expect(bar).toContain('SiteTerminalInspectButton');
    expect(bar).toContain('data-details-rail="1"');
    expect(bar).not.toMatch(/from ['"]\.\/SiteTerminal\.jsx['"]/);
    const markets = read('../../pages/Markets.jsx');
    const raffle = read('../../pages/Raffle.jsx');
    const rooms = read('../../pages/LockRoom.jsx');
    const covenant = read('../../pages/CovenantInteractive.jsx');
    const held = read('../../pages/HeldLock.jsx');
    expect(markets).not.toContain('text-[#49EACB]">Explore');
    expect(raffle).not.toContain('text-[#f6d98a]">Explore');
    expect(rooms).not.toContain('room.accent }}>Explore');
    expect(covenant).not.toMatch(/>\s*Registry\s*</);
    expect(covenant).not.toMatch(/>\s*Return to Explorer\s*</);
    expect(held).not.toContain('text-[#f6d98a]">10,000 KAS draw');
  });
});
