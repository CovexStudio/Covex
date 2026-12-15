import { describe, expect, it } from 'vitest';
import { chessMatchCompileBody, chessMatchReading } from './chessMatchCheck.js';

describe('ChessMatch check', () => {
  it('asks the compiler without rewriting the file or building a game', () => {
    const body = chessMatchCompileBody('contract ChessMatch() { entry timeout() { require(true); } }');
    expect(body.constructor_args).toHaveLength(7);
    expect(body).not.toHaveProperty('node_url');
    const reading = chessMatchReading({
      success: false,
      compiler_message: 'compile error: expected unary',
    });
    expect(reading.compiles).toBe(false);
    expect(reading.parsed).toBe(false);
    expect(reading.fileRewritten).toBe(false);
    expect(reading.gameBuilt).toBe(false);
    expect(reading.broadcast).toBe(false);
    expect(reading.submitted).toBe(false);
    expect(reading.reason).toContain('expected unary');
    expect(reading.reason).toContain('stays unparsed');
    expect(reading.reason).toContain('does not rewrite ChessMatch.sil');
    expect(reading.reason).toContain('does not build the chess game');
    expect(JSON.stringify(body)).not.toContain('covenant-submit');
  });
});
