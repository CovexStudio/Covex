import { describe, it, expect } from 'vitest';
import { heroCounts, ticBelowMinimum } from '../siteKinds.js';

const tic = (amount, placement) => ({ placement, state: { amount } });

describe('hero Live count (owner t34u)', () => {
  it('leaves out the tic tac toe coin below the 1 KAS minimum', () => {
    const rows = [tic(20, 'waiting'), tic(100, 'waiting'), tic(100, 'active'), tic(100, 'finished')];
    expect(ticBelowMinimum('tic_match', rows[0])).toBe(true);
    expect(heroCounts('tic_match', rows)).toEqual({ live: 2, finished: 1 });
  });
  it('counts every unfinished row for the other kinds', () => {
    const rows = [{ placement: 'waiting', state: { amount: 1 } }, { placement: 'active' }, { placement: 'finished' }];
    expect(heroCounts('connect4', rows)).toEqual({ live: 2, finished: 1 });
    expect(heroCounts('price_event', [])).toEqual({ live: 0, finished: 0 });
    expect(heroCounts('checkers', null)).toEqual({ live: 0, finished: 0 });
  });
});
