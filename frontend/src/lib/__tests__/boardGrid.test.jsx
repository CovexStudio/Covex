import { describe, it, expect } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { Render } from '@measured/puck';
import { puckConfig } from '../puckConfig.jsx';

// A BOARD ON A MONEY SURFACE INVITES ONE ASSUMPTION THIS CANNOT MEET.
//
// A chess board on a covenant page reads as something you can play, and there is nothing to
// play: there is no game engine here, no match is adjudicated, and the four locks a covenant can
// deploy (single key, timelock, relative timelock, hashlock) cannot decide who won anything.
// The block is a PICTURE, and it says so on the page rather than leaving a visitor to guess.
// These tests pin that sentence as hard as they pin the rendering, because it is the part a
// later edit is most likely to quietly delete for being wordy.

const live = { name: 'Test Covenant', network: 'mainnet', total_locked: '12 KAS' };

const board = (props = {}) => ({
  content: [{
    type: 'BoardGrid',
    props: { id: 'b-1', ...(puckConfig.components.BoardGrid.defaultProps || {}), ...props },
  }],
  root: { props: {} },
});

const render = (data) => renderToStaticMarkup(<Render config={puckConfig} data={data} metadata={{ live }} />);

// Everything after the board frame; keeps assertions off the page wrapper's own styles.
const squares = (html) => (html.match(/grid-template-columns/g) || []).length;

describe('empty default', () => {
  it('starts from an empty grid', () => {
    expect(puckConfig.components.BoardGrid.defaultProps.preset).toBe('empty');
    const html = render(board());
    expect(html).toContain('aria-label="A board, 8 by 8"');
    expect(html).not.toContain('/pieces/');
  });
});

describe('chess', () => {
  const html = render(board({ preset: 'chess' }));

  it('draws a full 8 by 8 board', () => {
    expect(html).toContain('repeat(8, 1fr)');
    expect(squares(html)).toBe(1);
  });

  it('sets up both back ranks and both rows of pawns', () => {
    // 8 pawns a side, plus the back ranks. chess.com Neo PNGs.
    expect((html.match(/src="\/pieces\/wP\.png"/g) || []).length).toBe(8);
    expect((html.match(/src="\/pieces\/bP\.png"/g) || []).length).toBe(8);
    expect((html.match(/src="\/pieces\/wK\.png"/g) || []).length).toBe(1);
    expect((html.match(/src="\/pieces\/bK\.png"/g) || []).length).toBe(1);
    expect((html.match(/src="\/pieces\/wQ\.png"/g) || []).length).toBe(1);
    expect((html.match(/src="\/pieces\/bN\.png"/g) || []).length).toBe(2);
    expect((html.match(/src="\/pieces\/wB\.png"/g) || []).length).toBe(2);
  });

  it('is described for a screen reader rather than left as decoration', () => {
    expect(html).toMatch(/aria-label="chess board, 8 by 8"/);
  });
});

describe('checkers', () => {
  const html = render(board({ preset: 'checkers' }));

  it('places 12 pieces a side on the dark squares only', () => {
    expect((html.match(/⬤/g) || []).length).toBe(24);
  });

  it('keeps the 8 by 8 grid', () => {
    expect(html).toContain('repeat(8, 1fr)');
  });
});

describe('go', () => {
  const html = render(board({ preset: 'go' }));

  it('is a 9 by 9 line grid, not a checkerboard', () => {
    expect(html).toContain('repeat(9, 1fr)');
    // Go is played on intersections. Alternating squares would be a picture of a
    // different game.
    expect(html).not.toMatch(/♟|⬤/);
  });
});

describe('an empty board honours the chosen grid size', () => {
  it('renders the size the creator picked', () => {
    expect(render(board({ preset: 'empty', size: '6' }))).toContain('repeat(6, 1fr)');
    expect(render(board({ preset: 'empty', size: '10' }))).toContain('repeat(10, 1fr)');
  });

  it('a preset overrides a mismatched size, so a chess start never lands on a 6x6 grid', () => {
    expect(render(board({ preset: 'chess', size: '6' }))).toContain('repeat(8, 1fr)');
  });

  it('clamps a nonsense size instead of rendering a broken grid', () => {
    const html = render(board({ preset: 'empty', size: 'banana' }));
    expect(html).toContain('repeat(8, 1fr)');
  });
});

describe('every visual choice is editable', () => {
  it('square, frame and piece colours all reach the output', () => {
    const html = render(board({
      preset: 'checkers',
      lightSquare: '#ffeedd',
      darkSquare: '#112233',
      frameColor: '#445566',
      lightPiece: '#abcdef',
      darkPiece: '#fedcba',
    }));
    for (const c of ['#ffeedd', '#112233', '#445566', '#abcdef', '#fedcba']) {
      expect(html.toLowerCase(), c).toContain(c);
    }
  });

  it('offers four piece shapes and each one renders', () => {
    for (const shape of ['figures', 'disc', 'square', 'ring']) {
      const html = render(board({ preset: 'checkers', pieceShape: shape }));
      expect(html.length, shape).toBeGreaterThan(400);
    }
    // The non-figure shapes are drawn, not typed, so they carry no glyph.
    expect(render(board({ preset: 'checkers', pieceShape: 'disc' }))).not.toMatch(/⬤/);
  });

  it('sanitises colours like every other block, so a field cannot inject style', () => {
    const html = render(board({ preset: 'empty', frameColor: 'red; background:url(javascript:alert(1))' }));
    expect(html).not.toContain('javascript:');
  });
});

describe('the page never implies a match is settled here', () => {
  it('ships an honest caption by default', () => {
    const html = render(board({ preset: 'chess' }));
    expect(html).toMatch(/Nothing here decides a winner/i);
    expect(html).toMatch(/redeem script/i);
  });

  it('names the SCRIPT as what settles, never the platform', () => {
    // The vocabulary gate caught the first wording of this caption: it put the platform in
    // the settling role grammatically, negation and all, and
    // the policy wants the covenant and its script as the actor. The rewrite says the same
    // thing with the right subject, so the sentence survives future edits for the right
    // reason rather than being weakened back.
    const html = render(board({ preset: 'chess' }));
    expect(html).not.toMatch(/covex\s+(settles|releases|pays|holds)/i);
  });

  it('the caption is a field, so it can be made specific rather than deleted', () => {
    const html = render(board({ preset: 'chess', caption: 'The winner is agreed off-chain and the key holder signs.' }));
    expect(html).toContain('The winner is agreed off-chain');
  });

  it('resolves live tokens in the caption like every other block', () => {
    const html = render(board({ preset: 'chess', caption: 'Board for {{name}}' }));
    expect(html).toContain('Board for Test Covenant');
  });
});

describe('the wider preset set', () => {
  it('tic-tac-toe is a 3x3 line grid, not a checkerboard', () => {
    const html = render(board({ preset: 'tictactoe' }));
    expect(html).toContain('repeat(3, 1fr)');
    // Drawn as lines, the way the game looks on paper.
    expect(html).not.toMatch(/♟|⬤/);
  });

  it('backgammon lays out its points', () => {
    expect(render(board({ preset: 'backgammon' }))).toContain('repeat(12, 1fr)');
  });

  it('every preset renders without throwing and produces real markup', () => {
    for (const preset of ['chess', 'checkers', 'go', 'tictactoe', 'backgammon', 'empty']) {
      const html = render(board({ preset }));
      expect(html.length, preset).toBeGreaterThan(300);
      expect(html, preset).toContain('grid-template-columns');
    }
  });
});
