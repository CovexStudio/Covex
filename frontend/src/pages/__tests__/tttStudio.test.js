import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const SITE = readFileSync(fileURLToPath(new URL('../TicTacToe.jsx', import.meta.url)), 'utf8');
const HALL = readFileSync(fileURLToPath(new URL('../../components/TicTacToeHall.jsx', import.meta.url)), 'utf8');
const EXTRA = readFileSync(fileURLToPath(new URL('../../lib/puckCatalogExtra.jsx', import.meta.url)), 'utf8');

describe('tic-tac-toe hall is a native spend hall', () => {
  it('mounts the live grid once and keeps spend on the same click', () => {
    expect(SITE).not.toContain('PuckSurface');
    expect(SITE).not.toContain('buildStudioRecipe');
    expect(SITE).toContain('TttHallProvider');
    expect(SITE).toContain('cvx-cover-stage');
    expect(SITE).toContain('TttHallLobby');
    expect(SITE).toContain('TttHallClaim');
    expect(SITE).toContain('TttHallBoard');
    expect(HALL).toContain('payerFromClick');
    expect(HALL).toContain('data-ttt-tables="open"');
    expect(HALL).toContain('data-ttt-claim="win"');
    expect(HALL).toContain('fetchTttOrigin');
    expect(HALL).toContain('walkTttMatch');
    expect(HALL).toContain('pinned');
    expect(EXTRA).toContain('TttBoardFrame');
    expect(EXTRA).not.toContain("['X', '', 'O', '', 'X', '', 'O', '', 'X']");
  });
});
