/** American / English draughts. Dark squares only. White moves first. */
const FILES = 'abcdefgh';

function parse(s) {
  return [FILES.indexOf(s[0]), Number(s[1])];
}
function name(f, r) {
  return FILES[f] + r;
}
function dark(f, r) {
  return (f + r) % 2 === 1;
}

export class Checkers {
  constructor(fen) {
    this.reset();
    if (fen) this.load(fen);
  }

  reset() {
    this._turn = 'w';
    this._board = Array.from({ length: 8 }, () => Array(8).fill(null));
    for (let r = 1; r <= 3; r++) {
      for (let f = 0; f < 8; f++) {
        if (dark(f, r)) this._board[r - 1][f] = { c: 'w', k: false };
      }
    }
    for (let r = 6; r <= 8; r++) {
      for (let f = 0; f < 8; f++) {
        if (dark(f, r)) this._board[r - 1][f] = { c: 'b', k: false };
      }
    }
  }

  turn() {
    return this._turn;
  }

  get(square) {
    const [f, r] = parse(square);
    if (f < 0 || r < 1 || r > 8) return null;
    const p = this._board[r - 1][f];
    if (!p) return null;
    return { color: p.c, king: p.k, type: p.k ? 'k' : 'm' };
  }

  fen() {
    const w = [];
    const b = [];
    for (let r = 1; r <= 8; r++) {
      for (let f = 0; f < 8; f++) {
        const p = this._board[r - 1][f];
        if (!p) continue;
        const tag = (p.k ? 'K' : '') + name(f, r);
        (p.c === 'w' ? w : b).push(tag);
      }
    }
    return `${this._turn}:${w.join(',')}|${b.join(',')}`;
  }

  load(fen) {
    this._board = Array.from({ length: 8 }, () => Array(8).fill(null));
    const [head, rest] = String(fen).split(':');
    this._turn = head === 'b' ? 'b' : 'w';
    const [ws, bs] = (rest || '').split('|');
    const put = (list, c) => {
      (list || '').split(',').filter(Boolean).forEach((tok) => {
        const king = tok[0] === 'K';
        const sq = king ? tok.slice(1) : tok;
        const [f, r] = parse(sq);
        if (f >= 0 && r >= 1 && r <= 8) this._board[r - 1][f] = { c, k: king };
      });
    };
    put(ws, 'w');
    put(bs, 'b');
  }

  _pieceMoves(f, r, p, jumpsOnly) {
    const dirs = p.k
      ? [[1, 1], [1, -1], [-1, 1], [-1, -1]]
      : p.c === 'w'
        ? [[1, 1], [-1, 1]]
        : [[1, -1], [-1, -1]];
    const quiet = [];
    const jumps = [];
    for (const [df, dr] of dirs) {
      const f1 = f + df;
      const r1 = r + dr;
      if (f1 < 0 || f1 > 7 || r1 < 1 || r1 > 8) continue;
      const mid = this._board[r1 - 1][f1];
      if (!mid) {
        if (!jumpsOnly) quiet.push({ from: name(f, r), to: name(f1, r1), captures: [] });
        continue;
      }
      if (mid.c === p.c) continue;
      const f2 = f + df * 2;
      const r2 = r + dr * 2;
      if (f2 < 0 || f2 > 7 || r2 < 1 || r2 > 8) continue;
      if (this._board[r2 - 1][f2]) continue;
      jumps.push({ from: name(f, r), to: name(f2, r2), captures: [name(f1, r1)] });
    }
    return jumps.length ? jumps : (jumpsOnly ? [] : quiet);
  }

  _allMoves(color, jumpsOnly) {
    const out = [];
    for (let r = 1; r <= 8; r++) {
      for (let f = 0; f < 8; f++) {
        const p = this._board[r - 1][f];
        if (p && p.c === color) out.push(...this._pieceMoves(f, r, p, jumpsOnly));
      }
    }
    const jumps = out.filter((m) => m.captures.length);
    return jumps.length ? jumps : out;
  }

  moves(square) {
    const all = this._allMoves(this._turn, false);
    if (!square) return all;
    return all.filter((m) => m.from === square);
  }

  move({ from, to }) {
    const legal = this.moves(from).find((m) => m.to === to);
    if (!legal) return null;
    const [ff, fr] = parse(from);
    const [tf, tr] = parse(to);
    const p = this._board[fr - 1][ff];
    if (!p) return null;
    this._board[fr - 1][ff] = null;
    for (const cap of legal.captures) {
      const [cf, cr] = parse(cap);
      this._board[cr - 1][cf] = null;
    }
    let kinged = false;
    if (!p.k && ((p.c === 'w' && tr === 8) || (p.c === 'b' && tr === 1))) {
      p.k = true;
      kinged = true;
    }
    this._board[tr - 1][tf] = p;
    const more = !kinged && legal.captures.length
      ? this._pieceMoves(tf, tr, p, true)
      : [];
    if (more.length) {
      return { from, to, captures: legal.captures, more: true, color: p.c };
    }
    this._turn = this._turn === 'w' ? 'b' : 'w';
    return { from, to, captures: legal.captures, more: false, color: p.c };
  }

  count(color) {
    let n = 0;
    for (const row of this._board) for (const p of row) if (p && p.c === color) n += 1;
    return n;
  }

  isOver() {
    if (this.count('w') === 0 || this.count('b') === 0) return true;
    return this._allMoves(this._turn, false).length === 0;
  }

  winner() {
    if (this.count('w') === 0) return 'b';
    if (this.count('b') === 0) return 'w';
    if (this._allMoves(this._turn, false).length === 0) return this._turn === 'w' ? 'b' : 'w';
    return null;
  }
}

export default Checkers;
