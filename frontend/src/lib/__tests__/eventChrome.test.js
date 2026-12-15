import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const read = (rel) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');

describe('every event route mounts Details', () => {
  it('lock rooms, chess, raffle, markets, and checkers register the shared sheet', () => {
    for (const file of [
      '../../pages/LockRoom.jsx',
      '../../components/ChessHall.jsx',
      '../../components/TicTacToeHall.jsx',
      '../../pages/Raffle.jsx',
      '../../components/RaffleHall.jsx',
      '../../pages/HeldLock.jsx',
      '../../pages/Markets.jsx',
      '../../pages/Checkers.jsx',
    ]) {
      expect(read(file), file).toContain('<EventChrome');
    }
    expect(read('../../components/ExploreReturn.jsx')).toContain('aria-label="Back to Explore"');
    expect(read('../../pages/Checkers.jsx')).not.toContain('Back to the explorer');
    const chrome = read('../../components/EventChrome.jsx');
    expect(chrome).toContain('setOpen((v) => !v)');
    expect(chrome).toContain('useLayoutEffect');
    const term = read('../../components/SiteTerminal.jsx');
    expect(term).toContain('data-site-terminal="close"');
    expect(term).toContain('aria-label="Close details"');
    expect(term).toContain('site-terminal-x');
    expect(term).toContain('×');
  });
});
