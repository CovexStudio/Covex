// CC-POLISH-CHESS (grokbot2): smallest deposit from KIP-9 storage mass (0.7 KAS; 0.1 was refused
// in wallet run 02), readable open game buttons, plain rule wording.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const SRC = (p) => readFileSync(resolve(__dirname, '..', p), 'utf8');

describe('chess polish', () => {
  it('opens from 0.7 KAS and says so', () => {
    const s = SRC('components/ChessGamePage.jsx');
    expect(s).toMatch(/export const CHESS_MIN_SOMPI = 70000000;/);
    expect(s).toMatch(/export const CHESS_MIN_TEXT = '0\.7';/);
    expect(s).toMatch(/Deposit \(KAS, \{CHESS_MIN_TEXT\} to 1,000,000\)/);
    expect(s).not.toMatch(/The deposit is 1 to 1,000,000 KAS/);
  });
  it('open games show View board as a button next to Join', () => {
    const s = SRC('components/ChessGamePage.jsx');
    expect(s).toMatch(/<span className="chg-waiting-act">/);
    expect(s).toMatch(/>View board<\/Link>/);
    expect(SRC('components/ChessGamePage.css')).toMatch(/\.chg-waiting \.cg-btn \{ white-space: nowrap; \}/);
  });
  it('rules read as plain words', () => {
    const s = SRC('lib/covenantGames.js');
    expect(s).toMatch(/A game is won by taking the king\./);
    expect(s).not.toMatch(/Mate is won/);
  });
});
