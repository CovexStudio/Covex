import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  START_BOARD_HEX, START_CAPTION, FLOW_STEPS, DRAW_COPY, BOARD_GAME_KINDS,
  boardCodes, pieceKey, startCodes, drawResult, shouldPlayDrawAnimation, markDrawAnimationShown,
} from '../startBoard.js';
import StartBoard, { StartFlow } from '../../components/startBoards/StartBoard.jsx';
import DrawReveal from '../../components/startBoards/DrawReveal.jsx';

describe('starting positions', () => {
  it('packs a standard chess starting position, 32 pieces, a1 rook and e1 king', () => {
    expect(START_BOARD_HEX).toMatch(/^[0-9a-f]{128}$/);
    const codes = boardCodes(START_BOARD_HEX);
    expect(codes).toHaveLength(64);
    expect(codes.filter(Boolean)).toHaveLength(32);
    expect(pieceKey(codes[0])).toBe('wR'); // a1
    expect(pieceKey(codes[4])).toBe('wK'); // e1
    expect(pieceKey(codes[60])).toBe('bK'); // e8
    expect(pieceKey(codes[56])).toBe('bR'); // a8
    expect(pieceKey(codes[8])).toBe('wP');
    expect(startCodes('chess')).toEqual(codes);
  });
  it('places 24 checkers pieces and empty Connect 4 and tic tac toe boards', () => {
    expect(startCodes('checkers').filter(Boolean)).toHaveLength(24);
    expect(startCodes('connect4')).toEqual(new Array(42).fill(0));
    expect(startCodes('tic_match')).toEqual(new Array(9).fill(0));
  });
});

describe('draw copy and animation gate', () => {
  it('names White, Black, first and second without dashes or the word template', () => {
    const texts = [
      ...Object.values(START_CAPTION),
      ...Object.values(DRAW_COPY),
      ...FLOW_STEPS,
      drawResult({ kind: 'chess', myColor: 'black', you: true }).text,
      drawResult({ kind: 'tic_match', myFirst: true, you: true }).text,
    ].join('\n');
    expect(texts).not.toMatch(/[\u2013\u2014]/);
    expect(texts).not.toMatch(/template/i);
    expect(drawResult({ kind: 'chess', myColor: 'white', you: true }).label).toBe('White');
    expect(drawResult({ kind: 'chess', myColor: 'black', you: true }).role).toBe('black');
    expect(drawResult({ kind: 'connect4', myFirst: false, you: true }).role).toBe('second');
  });
  it('plays the draw animation only once per game at ply 0', () => {
    const store = {};
    const mem = { getItem: (k) => store[k] ?? null, setItem: (k, v) => { store[k] = String(v); } };
    vi.stubGlobal('sessionStorage', mem);
    expect(shouldPlayDrawAnimation({ ready: true, ply: 0, id: 'abc' })).toBe(true);
    expect(shouldPlayDrawAnimation({ ready: true, ply: 2, id: 'abc' })).toBe(false);
    expect(shouldPlayDrawAnimation({ ready: false, ply: 0, id: 'abc' })).toBe(false);
    markDrawAnimationShown('abc');
    expect(shouldPlayDrawAnimation({ ready: true, ply: 0, id: 'abc' })).toBe(false);
    vi.unstubAllGlobals();
  });
});

describe('start board render', () => {
  it('renders a full starting visual for every board game', () => {
    expect(BOARD_GAME_KINDS).toEqual(['chess', 'tic_match', 'connect4', 'checkers']);
    const chess = renderToStaticMarkup(<StartBoard kind="chess" />);
    expect(chess).toContain('data-start-board="chess"');
    expect((chess.match(/sb-piece/g) || []).length).toBe(32);
    expect(chess).toContain('/pieces/wK.png');
    expect(chess).toContain('/pieces/bQ.png');
    expect(chess).toContain('White at the near side');
    const ck = renderToStaticMarkup(<StartBoard kind="checkers" />);
    expect((ck.match(/sb-man /g) || []).length).toBe(24);
    const c4 = renderToStaticMarkup(<StartBoard kind="connect4" />);
    expect((c4.match(/sb-c4-cell/g) || []).length).toBe(42);
    const tic = renderToStaticMarkup(<StartBoard kind="tic_match" />);
    expect((tic.match(/sb-tic-cell/g) || []).length).toBe(9);
    const flow = renderToStaticMarkup(<StartFlow startLabel="Start a game" onStart={() => {}} />);
    expect(flow).toContain('Start a game');
    expect(flow).toContain('match that amount');
    expect(flow).not.toMatch(/template/i);
  });
  it('explains the on-chain draw while pending and after the result', () => {
    const pending = renderToStaticMarkup(<DrawReveal stage="idle" pending />);
    expect(pending).toContain('assigned at random on Kaspa');
    const shown = renderToStaticMarkup(<DrawReveal stage="shown" result={drawResult({ kind: 'chess', myColor: 'black', you: true })} />);
    expect(shown).toContain('You play Black.');
    expect(shown).toContain('near side');
  });
});
