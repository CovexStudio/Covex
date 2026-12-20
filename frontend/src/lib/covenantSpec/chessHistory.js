import { boardCodes, pieceKey, squareName } from '../chessTable.js';
import { hash, outputIndex, pointKey } from './indexedValues.js';

export function knownBoard(value) {
  if (typeof value !== 'string' || value.length !== 128) return null;
  const codes = boardCodes(value);
  if (!codes || codes.some(c => c && !pieceKey(c))) return null;
  return codes.filter(c => c === 6).length === 1 && codes.filter(c => c === 14).length === 1
    ? value.toLowerCase() : null;
}

// Keep positions actually observed while this game is open. Do not recover
// missing turns by executing notation from local storage.
export function observeBoard(history, row, origin) {
  if (!hash(origin) || row?.genesis_tx_id !== origin || (row.state?.member || row.member) !== 'router') return history;
  const { fields } = row.state || {};
  const board = knownBoard(fields?.board);
  const ply = outputIndex(fields?.ply);
  const txid = row.current_coin?.tx_id;
  const index = outputIndex(row.current_coin?.index);
  if (!board || !hash(txid) || index == null || ply == null) return history;
  const observed = { txid, index, ply, board };
  const existing = history.findIndex(h => pointKey(h) === pointKey(observed));
  if (existing >= 0) {
    // Drop incompatible records on rollback, including a conflicting
    // interpretation of an already observed outpoint.
    const old = history[existing];
    if (old.ply !== ply || old.board !== board) return [];
    return existing === history.length - 1 ? history : history.slice(0, existing + 1);
  }
  return [...history.filter(h => h.ply < ply), observed].slice(-128);
}

export function boardSquares(board, prior, flip = false) {
  const codes = boardCodes(knownBoard(board));
  if (!codes) return [];
  const previous = boardCodes(knownBoard(prior));
  return codes.map((_, n) => {
    const x = flip ? 7 - (n % 8) : n % 8;
    const y = flip ? n >> 3 : 7 - (n >> 3);
    const i = y * 8 + x;
    return { square: squareName(x, y), piece: pieceKey(codes[i]), dark: (x + y) % 2 === 0,
      changed: !!previous && previous[i] !== codes[i] };
  });
}

// Old logs are local display hints. Reject malformed or unbounded values
// before passing them to the move list and the last-square highlighter.
export function readMoveLog(text) {
  if (typeof text !== 'string' || text.length > 131072) return [];
  let rows;
  try { rows = JSON.parse(text); } catch { return []; }
  if (!Array.isArray(rows)) return [];
  const log = [];
  const square = s => typeof s === 'string' && /^[a-h][1-8]$/.test(s) ? s : undefined;
  for (const m of rows.slice(-512)) {
    if (!Number.isSafeInteger(m?.ply) || m.ply <= (log.at(-1)?.ply ?? 0)
      || typeof m.san !== 'string' || !/^[a-h1-8KQRBNOx+#=…?-]{1,16}$/.test(m.san)) continue;
    log.push({ ply: m.ply, san: m.san, from: square(m.from), to: square(m.to) });
  }
  return log;
}
