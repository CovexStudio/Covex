// ChessMatch.sil is left as checked in. This module does not rewrite it,
// build a game, or broadcast a claim.

const key = { kind: 'bytes', value: Array(32).fill(17), data: Array(32).fill(17) };
const int = (value) => ({ kind: 'int', value, data: value });

/** The constructor used when asking the pinned compiler about ChessMatch.sil. */
export function chessMatchCompileBody(source) {
  return {
    source: String(source || ''),
    constructor_args: [key, key, key, int(1000), int(1), int(18000), int(18000)],
  };
}

/** The compiler answer. A script still does not build the game. */
export function chessMatchReading(data) {
  const message = String((data && (data.compiler_message || data.error)) || '');
  const compiled = !!(data && data.success === true && data.script_hex);
  const shown = message || 'The compiler did not return a redeem script.';
  const sentence = shown && !/[.]$/.test(shown) ? `${shown}.` : shown;
  return {
    compiles: compiled,
    parsed: compiled,
    fileRewritten: false,
    gameBuilt: false,
    broadcast: false,
    fundable: false,
    submitted: false,
    message: shown,
    reason: compiled
      ? 'The compiler returned whiteTimeout, blackTimeout, resign, and draw. The ply machine binds the next lock. This page does not broadcast.'
      : `${sentence} ChessMatch.sil stays unparsed. This page does not rewrite ChessMatch.sil and does not build the chess game.`,
  };
}
