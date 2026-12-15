(function(root){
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

class Checkers {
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



root.Checkers = Checkers;
})(typeof window!=="undefined"?window:globalThis);
;(function () {
  if (window.__cvxCheckersApp) return;
  if (document.getElementById('boardPhoto')) return;
  if (!document.getElementById('board') || !document.getElementById('openBtn') || !window.Checkers) return;
  window.__cvxCheckersApp = true;
  var ARENA = '02fa8e5d680dedeead3d00b6b8a838057c5b8d91f266de451fefdd47deaabc6c';
  var FEE_BPS = 200;
  var $ = function (id) { return document.getElementById(id); };
  var norm = function (a) { return String(a || '').trim().toLowerCase(); };
  var same = function (a, b) { return !!a && !!b && norm(a) === norm(b); };
  var boot = { address: '', tableId: '' };
  var match = null, selected = null, busy = false;
  function game() { try { return new Checkers(match && match.fen || undefined); } catch { return new Checkers(); } }
  function myColor() {
    if (!boot.address || !match) return null;
    if (same(match.white, boot.address)) return 'w';
    if (same(match.black, boot.address)) return 'b';
    return null;
  }
  function paint() {
    var g = game();
    var col = myColor();
    var black = col === 'b';
    var files = black ? 'hgfedcba' : 'abcdefgh';
    var ranks = black ? [1, 2, 3, 4, 5, 6, 7, 8] : [8, 7, 6, 5, 4, 3, 2, 1];
    var board = $('board');
    if (!board) return;
    board.innerHTML = '';
    for (var ri = 0; ri < ranks.length; ri++) {
      var r = ranks[ri];
      for (var fi = 0; fi < files.length; fi++) {
        var f = files[fi];
        var sq = f + r;
        var el = document.createElement('div');
        var fileIdx = 'abcdefgh'.indexOf(f);
        el.className = 'sq ' + ((fileIdx + r) % 2 === 1 ? 'dk' : 'lt');
        var p = g.get(sq);
        if (p) {
          var man = document.createElement('span');
          man.className = 'man ' + p.color + (p.king ? ' k' : '');
          el.appendChild(man);
        }
        if (selected === sq) el.classList.add('sel');
        el.onclick = (function (s) { return function () { onSq(s); }; })(sq);
        board.appendChild(el);
      }
    }
    if ($('you')) $('you').textContent = col ? ('You play ' + (col === 'w' ? 'White' : 'Black') + ' · pieces on your side') : '';
    var st = match && match.status || '';
    if ($('status')) {
      if (!match) $('status').textContent = 'Lock a stake to open a table. You do not pick a side.';
      else if (st === 'seeking') $('status').textContent = 'Waiting for another player to lock ' + match.stakeKas + ' KAS.';
      else if (st === 'matched') $('status').textContent = 'Both seated. Click ready.';
      else if (st === 'live') $('status').textContent = g.winner() ? ((g.winner() === 'w' ? 'White' : 'Black') + ' wins') : ((g.turn() === 'w' ? 'White' : 'Black') + ' to move');
    }
    if ($('openBtn')) $('openBtn').hidden = !!match;
    if ($('joinBtn')) $('joinBtn').hidden = !(match && st === 'seeking' && boot.address && !same(match.owner || match.host, boot.address));
    if ($('readyBtn')) $('readyBtn').hidden = !(st === 'matched' && col);
    if ($('copyBtn')) $('copyBtn').hidden = !(match && st === 'seeking');
    if ($('share')) $('share').textContent = match ? ('https://covex.studio/checkers?m=' + match.hostTx) : '';
    if ($('payBtn')) $('payBtn').hidden = !(match && (st === 'white_win' || st === 'black_win' || g.isOver()) && same(match.owner || match.host, boot.address) && !match.settled);
  }
  function onSq(sq) {
    if (!match || match.status !== 'live' || !window.Covex) return;
    var col = myColor(); var g = game(); if (!col || g.turn() !== col) return;
    if (selected && selected !== sq) {
      var mv = g.move({ from: selected, to: sq });
      selected = mv && mv.more ? sq : null;
      if (mv) {
        var next = Object.assign({}, match, { fen: g.fen(), turn: g.turn(), moves: (match.moves || []).concat([mv]) });
        var win = g.winner();
        if (win === 'w') next.status = 'white_win';
        if (win === 'b') next.status = 'black_win';
        Covex.stateSet(next.hostTx, next).then(function (d) { match = d.chess || next; paint(); });
        return;
      }
    }
    var p = g.get(sq);
    selected = (p && p.color === col) ? sq : null;
    paint();
  }
  if ($('openBtn')) $('openBtn').onclick = function () {
    if (!window.Covex || busy) return;
    busy = true; if ($('msg')) $('msg').textContent = 'Waiting for wallet…';
    var n = Number($('stake') && $('stake').value) || 1;
    Covex.deploy(n).then(function (d) {
      var row = { hostTx: d.hostTx, hostP2sh: d.hostP2sh, redeemHex: d.redeemHex, stakeKas: n, game: 'checkers',
        host: norm(d.owner), owner: norm(d.owner), white: null, black: null, joiner: null,
        ready: {}, moves: [], fen: new Checkers().fen(), turn: 'w', status: 'seeking', feeBps: FEE_BPS, arena: ARENA };
      return Covex.stateSet(d.hostTx, row).then(function () {
        match = row; boot.tableId = d.hostTx; Covex.nav('/checkers?m=' + d.hostTx); paint();
      });
    }).catch(function (e) { if ($('msg')) $('msg').textContent = e.message || String(e); }).then(function () { busy = false; });
  };
  if ($('joinBtn')) $('joinBtn').onclick = function () {
    if (!match || !window.Covex) return;
    Covex.send(match.hostP2sh, match.stakeKas).then(function () {
      var colors = Covex.assignSides(match.host || match.owner, boot.address, match.hostTx);
      var row = Object.assign({}, match, colors, { joiner: norm(boot.address), status: 'matched' });
      return Covex.stateSet(row.hostTx, row);
    }).then(function (d) { match = d.chess || match; paint(); }).catch(function (e) { if ($('msg')) $('msg').textContent = e.message || String(e); });
  };
  if ($('readyBtn')) $('readyBtn').onclick = function () {
    if (!match) return;
    var ready = Object.assign({}, match.ready || {});
    ready[norm(boot.address)] = true;
    var both = match.white && match.black && ready[norm(match.white)] && ready[norm(match.black)];
    var row = Object.assign({}, match, { ready: ready, status: both ? 'live' : 'matched' });
    Covex.stateSet(row.hostTx, row).then(function (d) { match = d.chess || row; paint(); });
  };
  if ($('copyBtn')) $('copyBtn').onclick = function () {
    var url = 'https://covex.studio/checkers?m=' + match.hostTx;
    if (navigator.clipboard) navigator.clipboard.writeText(url);
    if ($('msg')) $('msg').textContent = url;
  };
  if ($('payBtn')) $('payBtn').onclick = function () {
    if (!match || !window.Covex) return;
    var g = game();
    var win = g.winner() || (match.status === 'white_win' ? 'w' : 'b');
    var winner = win === 'w' ? match.white : match.black;
    Covex.spend(winner, match.hostTx, match.redeemHex).then(function () {
      var fee = match.stakeKas * 2 * FEE_BPS / 10000;
      if (same(boot.address, winner) && fee > 0) return Covex.send(match.hostP2sh, fee);
    }).then(function () {
      match.settled = true; match.status = win === 'w' ? 'white_win' : 'black_win';
      return Covex.stateSet(match.hostTx, match);
    }).catch(function (e) { if ($('msg')) $('msg').textContent = e.message || String(e); });
  };
  function onBoot(d) {
    boot = Object.assign(boot, d || {}, { address: norm(d && d.address) });
    if (d && d.tableId) boot.tableId = d.tableId;
    if (boot.tableId && window.Covex && Covex.stateGet) {
      Covex.stateGet(boot.tableId).then(function (x) { if (x && x.chess) match = x.chess; paint(); });
    }
    paint();
  }
  window.addEventListener('covex-boot', function (e) { onBoot(e.detail); });
  if (window.Covex && Covex.boot) onBoot(Covex.boot);
  if (window.Covex && Covex.onBoot) Covex.onBoot(onBoot);
  paint();
})();
