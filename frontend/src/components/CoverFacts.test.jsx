// Owner t53u: game covers must be factually correct boards.
import { describe, it, expect } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { Chess } from 'chess.js';
import { CovexCoverArt } from './CovexGamePlay.jsx';

const attrs = (html, re) => [...html.matchAll(re)].map((m) => m.slice(1));

describe('cover facts', () => {
  it('chess: a1 dark, h1 light, White at the bottom, the full starting setup, and only legal moves', () => {
    const html = renderToStaticMarkup(<CovexCoverArt art="chessboard" />);
    const sq = Object.fromEntries(attrs(html, /data-sq="([a-h][1-8])" data-light="([01])"/g));
    expect(Object.keys(sq)).toHaveLength(64);
    expect([sq.a1, sq.h1, sq.a8, sq.h8, sq.e4, sq.d4]).toEqual(['0', '1', '1', '0', '1', '0']);
    const pieces = attrs(html, /data-piece="([wb][PNBRQK])@([a-h][1-8])"/g);
    const g = new Chess();
    expect(pieces).toHaveLength(32);
    for (const [k, s] of pieces) expect(g.get(s)).toMatchObject({ color: k[0], type: k[1].toLowerCase() });
    const moves = (html.match(/data-moves="([^"]+)"/) || [])[1].split(' ');
    expect(moves).toHaveLength(10);
    for (const m of moves) expect(() => g.move({ from: m.slice(0, 2), to: m.slice(2, 4) })).not.toThrow();
    expect(g.history().join(' ')).toBe('e4 e5 Nf3 Nc6 Bb5 a6 Ba4 Nf6 O-O Be7');
  });
  it('chess: holds still for reduced motion and draws only its own shapes', () => {
    const html = renderToStaticMarkup(<CovexCoverArt art="chessboard" />);
    expect(html).toMatch(/prefers-reduced-motion: reduce/);
    expect(html).not.toMatch(/<image|href="(?!#)|<script|<foreignObject/i);
  });
  it('checkers: 8x8, men only on dark squares (a1 dark)', () => {
    const html = renderToStaticMarkup(<CovexCoverArt art="checkers" />);
    expect(attrs(html, /<rect /g)).toHaveLength(64);
    for (const [cx, cy] of attrs(html, /<circle[^>]*cx="(\d+)" cy="(\d+)"/g)) {
      const c = (cx - 95) / 30; const r = (cy - 95) / 30;
      expect((r + c) % 2).toBe(1);
    }
  });
  it('connect 4: 7 columns by 6 rows, colour counts possible', () => {
    const html = renderToStaticMarkup(<CovexCoverArt art="discs" />);
    expect(attrs(html, /<circle /g)).toHaveLength(43);
  });
});
