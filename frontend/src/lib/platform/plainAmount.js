// plainAmount.js (2026-12-17). Turns a declared payout amount such as
// "(stake * 100 / 10000) * 2" into plain English with a real percentage ("2 percent of the stake").
// Pure. It reads the expression only, never invents a value: when an amount is not a sum of
// numbers times one name each, it falls back to the expression with every operator in words.

import { kasText } from './kindView.js';

const NAMED = {
  value: "the coin's value",
  fee: 'the network fee',
  tip_daa: 'the current DAA score',
  coin_daa: "the coin's DAA score",
};

export function nameWords(name) {
  const n = String(name || '').replace(/^state\./, '').replace(/^this\./, '').replace(/^init_/, '');
  if (NAMED[n]) return NAMED[n];
  return 'the ' + n.replace(/_/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().trim();
}

function tokenize(src) {
  const out = [];
  const re = /\s*(?:(\d+(?:\.\d+)?)|([A-Za-z_][\w.]*)|(.))/gy;
  let m;
  while (re.lastIndex < src.length && (m = re.exec(src))) {
    if (m[1] !== undefined) out.push({ t: 'n', v: m[1] });
    else if (m[2] !== undefined) out.push({ t: 'id', v: m[2] });
    else if (m[3] !== undefined && m[3].trim()) out.push({ t: 'op', v: m[3] });
  }
  return out;
}

// Use a bounded fixed-point representation for symbolic simplification. If
// an operation cannot be expressed exactly, read its original expression.
const SCALE = 10n ** 18n;
function decimal(literal) {
  const [whole, fraction = ''] = literal.split('.');
  if (whole.length > 32 || fraction.length > 18) throw new Error('long literal');
  return BigInt(whole) * SCALE + BigInt(fraction.padEnd(18, '0'));
}
function divideExact(n, d) {
  if (!d || n % d !== 0n) throw new Error('keep the exact division');
  return n / d;
}
const lin = (k = 0n, terms = new Map()) => ({ k, terms });
const isConst = (a) => a.terms.size === 0;
function add(a, b, s) {
  const terms = new Map(a.terms);
  for (const [n, c] of b.terms) terms.set(n, (terms.get(n) || 0n) + s * c);
  for (const [n, c] of terms) if (c === 0n) terms.delete(n);
  return lin(a.k + s * b.k, terms);
}
function scale(a, f, divisor = SCALE) {
  const terms = new Map();
  for (const [n, c] of a.terms) terms.set(n, divideExact(c * f, divisor));
  return lin(divideExact(a.k * f, divisor), terms);
}

function parse(src) {
  const toks = tokenize(String(src || ''));
  let i = 0;
  const peek = () => toks[i];
  const expr = () => {
    let a = term();
    while (peek() && peek().t === 'op' && (peek().v === '+' || peek().v === '-')) {
      const op = toks[i++].v;
      a = add(a, term(), op === '-' ? -1n : 1n);
    }
    return a;
  };
  const term = () => {
    let a = factor();
    while (peek() && peek().t === 'op' && (peek().v === '*' || peek().v === '/')) {
      const op = toks[i++].v;
      const b = factor();
      if (op === '*') {
        if (isConst(b)) a = scale(a, b.k);
        else if (isConst(a)) a = scale(b, a.k);
        else throw new Error('not linear');
      } else {
        if (!isConst(b) || b.k === 0n) throw new Error('not linear');
        a = scale(a, SCALE, b.k);
      }
    }
    return a;
  };
  const factor = () => {
    const t = toks[i++];
    if (!t) throw new Error('end');
    if (t.t === 'n') return lin(decimal(t.v));
    if (t.t === 'id') return lin(0n, new Map([[t.v, SCALE]]));
    if (t.v === '-') return scale(factor(), -SCALE);
    if (t.v === '(') { const a = expr(); if (!peek() || peek().v !== ')') throw new Error('paren'); i++; return a; }
    throw new Error('token');
  };
  const out = expr();
  if (i !== toks.length) throw new Error('rest');
  return out;
}


// Nonlinear expressions (a product of two names, nested parentheses) are read as a tree and spoken.
function parseAst(src) {
  const toks = tokenize(String(src || ''));
  let i = 0;
  const peek = () => toks[i];
  const expr = () => {
    let a = term();
    while (peek() && peek().t === 'op' && (peek().v === '+' || peek().v === '-')) { const op = toks[i++].v; a = { k: op, a, b: term() }; }
    return a;
  };
  const term = () => {
    let a = factor();
    while (peek() && peek().t === 'op' && (peek().v === '*' || peek().v === '/')) { const op = toks[i++].v; a = { k: op, a, b: factor() }; }
    return a;
  };
  const factor = () => {
    const t = toks[i++];
    if (!t) throw new Error('end');
    if (t.t === 'n') return { k: 'n', v: t.v };
    if (t.t === 'id') return { k: 'id', v: t.v };
    if (t.v === '-') return { k: 'neg', a: factor() };
    if (t.v === '(') { const a = expr(); if (!peek() || peek().v !== ')') throw new Error('paren'); i++; return a; }
    throw new Error('token');
  };
  const out = expr();
  if (i !== toks.length) throw new Error('rest');
  return out;
}

const isNum = (n, v) => n && n.k === 'n' && n.v === String(v);
const isBpsName = (n) => n && n.k === 'id' && /bps$/i.test(n.v.replace(/^state\./, ''));
function factors(n, sign = 1, out = []) {
  if (n.k === '*') { factors(n.a, sign, out); factors(n.b, sign, out); }
  else if (n.k === '/') { factors(n.a, sign, out); factors(n.b, -sign, out); }
  else out.push({ n, sign });
  return out;
}
const RATE_WORDS = { 1: '', 2: 'twice ', 3: 'three times ', 4: 'four times ' };

function speak(n, top = false) {
  if (n.k === 'n') return n.v;
  if (n.k === 'id') return nameWords(n.v);
  if (n.k === 'neg') return 'minus ' + speak(n.a);
  if (n.k === '+' || n.k === '-') {
    const t = speak(n.a) + (n.k === '+' ? ' plus ' : ' minus ') + speak(n.b);
    return top ? t : '(' + t + ')';
  }
  const fs = factors(n);
  const tp = fs.filter((f) => f.sign > 0), bot = fs.filter((f) => f.sign < 0);
  // X * rate_bps / 10000 (times a whole number): "twice the fee bps rate of the X".
  const bps = tp.find((f) => isBpsName(f.n));
  if (bps && bot.length === 1 && isNum(bot[0].n, 10000)) {
    const rest = tp.filter((f) => f !== bps);
    const consts = rest.filter((f) => f.n.k === 'n');
    const names = rest.filter((f) => f.n.k !== 'n');
    const mult = consts.reduce((m, f) => /^[1-4]$/.test(f.n.v) ? m * BigInt(f.n.v) : 0n, 1n);
    if (names.length >= 1 && RATE_WORDS[mult] !== undefined) {
      const base = names.map((f) => speak(f.n)).join(' times ');
      const rate = bps.n.v.replace(/^state\./, '').replace(/_/g, ' ');
      return RATE_WORDS[mult] + 'the ' + rate + ' rate of ' + base;
    }
  }
  let t = tp.map((f) => speak(f.n)).join(' times ') || '1';
  for (const f of bot) t += ' divided by ' + speak(f.n);
  return t;
}

function plainNonlinear(src) {
  try { return speak(parseAst(src), true); } catch { return null; }
}

function num(n) {
  const digits = (n % SCALE).toString().padStart(18, '0').replace(/0+$/, '');
  return String(n / SCALE) + (digits ? '.' + digits : '');
}

const magnitude = (n) => n < 0n ? -n : n;
function termText(name, c) {
  const who = nameWords(name);
  const a = magnitude(c);
  if (a === SCALE) return who;
  if (a % SCALE === 0n && a <= 10n * SCALE) return (a === 2n * SCALE ? 'twice ' : num(a) + ' times ') + who;
  return num(a * 100n) + ' percent of ' + who;
}

/** The amount in plain English, or '' for an empty expression. */
export function plainAmount(expr) {
  const src = String(expr ?? '').trim();
  if (!src) return '';
  let f;
  try { f = parse(src); } catch { f = null; }
  if (!f) {
    const nl = plainNonlinear(src);
    if (nl) return nl;
    return src
      .replace(/\bstate\./g, '')
      .replace(/[A-Za-z_][\w.]*/g, (w) => nameWords(w).replace(/^the /, ''))
      .replace(/\s*\*\s*/g, ' times ')
      .replace(/\s*\/\s*/g, ' divided by ')
      .replace(/\s*\+\s*/g, ' plus ')
      .replace(/\s+-\s+|(?<=\w)-(?=[\w(])/g, ' minus ')
      .replace(/\s+/g, ' ')
      .trim();
  }
  const parts = [];
  for (const [n, c] of f.terms) parts.push({ neg: c < 0, text: termText(n, c) });
  if (f.k) {
    const k = magnitude(f.k);
    parts.push({ neg: f.k < 0n, text: k >= 1000n * SCALE && k % SCALE === 0n ? kasText(k / SCALE) : num(k) });
  }
  if (!parts.length) return '0';
  return parts.map((p, k) => (k === 0 ? (p.neg ? 'minus ' : '') + p.text : (p.neg ? ' minus ' : ' plus ') + p.text)).join('');
}

/** "FeeVault (kaspa:p...)" or "FeeVault" becomes "the Fee vault". Other payees stay as written. */
export function plainPayee(to) {
  const t = String(to || '').trim();
  const m = t.match(/^([A-Z][A-Za-z0-9]*)(?: \((kaspa:[a-z0-9]+)\))?$/);
  if (!m) return t;
  const w = m[1].replace(/([a-z0-9])([A-Z])/g, '$1 $2').split(' ');
  return 'the ' + [w[0], ...w.slice(1).map((x) => x.toLowerCase())].join(' ');
}

// Readable names for short state fields, taken from what the contract's source says about them.
// Two-colour games (a white key wpk and a white fee tank tw): tw and tb are the two players' fee tanks.
// Opener and joiner games (tanks ta and tb): ta is the opener's tank, tb the joiner's.
export function fieldLabels(source) {
  const src = String(source || '');
  const m = {
    turn: 'side to move', lm: 'side that moved last', window: 'move window', jwin: 'join window',
    moves: 'number of moves', ply: 'number of moves',
  };
  if (/\bwpk\b/.test(src) && /\btw\b/.test(src)) {
    Object.assign(m, { tw: "White's fee tank", tb: "Black's fee tank", wpk: "White's wallet key", bpk: "Black's wallet key", wl: "White's clock", bl: "Black's clock" });
  } else if (/\bta\b/.test(src) && /\btb\b/.test(src)) {
    Object.assign(m, { ta: "opener's fee tank", tb: "joiner's fee tank", apk: "opener's wallet key", bpk: "joiner's wallet key" });
  }
  if (/\bcb\b/.test(src) && /\bca\b/.test(src)) Object.assign(m, { cb: "joiner's clock", ca: "opener's clock" });
  // Result field: the contract's own comment says what each result number means.
  const rm = src.match(/\bres:\s*1\s+([^,;.]+),\s*2\s+([^,;.]+),\s*3\s+([^,;.]+),\s*4\s+([^.;\n]+)/);
  if (/\bres\b/.test(src) && rm) {
    const say = (x) => { x = x.trim(); return /^(white|black|(?:the )?opener|(?:the )?joiner) wins$/.test(x) ? (/^(white|black)$/.test(x.split(' ')[0]) ? x[0].toUpperCase() + x.slice(1) : 'the ' + x) : (/^draw$/.test(x) ? 'the game is a draw' : (/^returned$/.test(x) ? 'both amounts were returned' : (/^aborted/.test(x) ? 'the game was aborted with no fee' : 'the result is ' + x))); };
    m.res = 'the result';
    m.__res = { 1: say(rm[1]), 2: say(rm[2]), 3: say(rm[3]), 4: say(rm[4]) };
    // A result set to a side number records that that side lost (the other side wins).
    if (/res:\s*1\s+opener wins/.test(src)) m.__resSide = { turn: 'the side to move loses', lm: 'the side that moved last loses' };
  }
  if (/\bprop_side\b/.test(src)) Object.assign(m, { prop_side: 'proposed side', prop_ts: 'proposal time', claimed: 'number of deposits already claimed' });
  if (/\bn_h\b/.test(src) && /\bn_b\b/.test(src)) Object.assign(m, { n_h: 'deposits on the higher side', n_b: 'deposits on the lower side' });
  return m;
}

const norm = (x) => String(x ?? '').replace(/\bstate\./g, '').replace(/\s+/g, '');

// Whole clock and tank formulas, recognised by shape, said as one short clause.
const LATE = 'fresh*lm*(coin_daa-t-cb*(2-lm)-ca*(lm-1))';
const OUT_OF_TIME = 't+cb*(2-turn)+ca*(turn-1)+fresh*(turn-lm)*(turn-lm)*(coin_daa-t)+1';

/** A whole condition in plain words, or '' when no special shape matches. */
export function clockCondition(w) {
  const l = norm(w?.left), r = norm(w?.right), op = w?.op;
  if (l === LATE && r === '0') {
    if (op === '<=' || op === '<') return 'the last move was made in time';
    if (op === '>' || op === '>=') return 'the last move came after its clock ran out';
  }
  if (l === 'tip_daa' && r === OUT_OF_TIME && (op === '>=' || op === '>')) return 'the side to move has run out of time';
  if (l === 'tip_daa' && r === 'coin_daa+window' && op === '>=') return 'the move window has passed since the last move';
  if (l === 'tip_daa' && r === 'coin_daa+jwin' && op === '>=') return 'the join window has passed since the game was opened';
  const mod = l.match(/^(\w+)%2$/);
  if (mod && (r === '0' || r === '1') && (op === '==' || op === '!=')) {
    const even = (r === '0') === (op === '==');
    const who = mod[1] === 'moves' ? 'number of moves' : 'the ' + mod[1].replace(/_/g, ' ');
    return `the ${who} is ${even ? 'even' : 'odd'}`;
  }
  return '';
}

/** A lock time in plain words, or '' when no special shape matches. */
export function clockLock(lock) {
  const x = norm(lock);
  if (x === OUT_OF_TIME) return 'the moment the side to move runs out of time';
  if (x === 'coin_daa+window' || x === 'OpTxInputDaaScore(0)+window') return "the coin's DAA score plus the move window";
  if (x === 'coin_daa+jwin' || x === 'OpTxInputDaaScore(0)+jwin') return "the coin's DAA score plus the join window";
  const sum = x.match(/^(.*?)\+(\d+)$/);
  if (sum && /[+\-*]/.test(sum[1])) return clockLock(sum[1]) ? `${clockLock(sum[1])} plus ${sum[2]}` : '';
  return '';
}

/** Tank selectors such as "tb * (2 - turn) + ta * (turn - 1)": the tank of one side. */
export function tankSelector(expr, labels = {}) {
  const x = norm(expr);
  let m = x.match(/^tb\*\(2-(\w+)\)\+ta\*\(\1-1\)$/) || x.match(/^ta\*\((\w+)-1\)\+tb\*\(2-\1\)$/);
  if (m) {
    if (m[1] === 'turn') return 'the fee tank of the side to move';
    if (m[1] === 'lm') return 'the fee tank of the side that moved last';
  }
  m = x.match(/^(ta|tb)-(fee)\*\((\w+)-1\)$/);
  if (m && labels[m[1]]) return `the ${labels[m[1]]}, minus the network fee if ${m[3] === 'turn' ? 'the opener is to move' : 'the opener moved last'}`;
  m = x.match(/^(ta|tb)-fee\*\(2-(\w+)\)$/);
  if (m && labels[m[1]]) return `the ${labels[m[1]]}, minus the network fee if ${m[2] === 'turn' ? 'the joiner is to move' : 'the joiner moved last'}`;
  m = x.match(/^(ta|tb)-fee$/);
  if (m && labels[m[1]]) return `the ${labels[m[1]]} minus the network fee`;
  return '';
}

/** Replaces short field names in a spoken phrase with their readable labels. */
export function labelWords(text, labels = {}) {
  let t = String(text ?? '');
  const withThe = (v) => (/^(the |[A-Z])/.test(v) ? v : 'the ' + v);
  // Protect labels already written out, so a label that contains another field word is not rewritten again.
  const held = [];
  const keep = (v) => { held.push(v); return '\u0000' + (held.length - 1) + '\u0000'; };
  const isWord = (ch) => ch !== undefined && /[A-Za-z0-9_]/.test(ch);
  const swap = (phrase, value, skipField) => {
    let out = '';
    let i = 0;
    while (i < t.length) {
      const j = t.indexOf(phrase, i);
      if (j < 0) { out += t.slice(i); break; }
      const end = j + phrase.length;
      const before = j > 0 ? t[j - 1] : undefined;
      const after = t[end];
      const okBefore = phrase[0] === ' ' || !isWord(before) || (before === ' ' );
      const boundaryBefore = !isWord(before);
      const boundaryAfter = !isWord(after);
      const fieldAfter = skipField && t.slice(end, end + 6) === ' field';
      if (boundaryBefore && boundaryAfter && !fieldAfter) { out += t.slice(i, j) + keep(value); i = end; }
      else { out += t.slice(i, j + 1); i = j + 1; }
    }
    t = out;
  };
  for (const [k, v] of Object.entries(labels).filter(([, x]) => typeof x === 'string').sort((a, b) => b[0].length - a[0].length)) {
    const name = k.replace(/_/g, ' ');
    swap('the ' + name + ' field', withThe(v), false);
    swap('the ' + name, withThe(v), true);
    swap(name, v, true);
  }
  t = t.replace(/\u0000(\d+)\u0000/g, (all, n) => held[Number(n)]);
  t = t.replace(/wallet key held in (?:the )?([^.]*?wallet key)/g, '$1');
  t = t.replace(/\bthe ((?:White|Black)'s )/g, '$1');
  return t;
}

/** Result conditions and changes in words, or '' when the field is not a known result. */
export function resultWords(field, op, value, labels = {}) {
  if (field !== 'res' || !labels.__res) return '';
  const v = String(value ?? '').replace(/^state\./, '').trim();
  if (op === 'becomes' && labels.__resSide && labels.__resSide[v]) return labels.__resSide[v];
  if (/^[1-4]$/.test(v) && (op === '==' || op === 'becomes')) return labels.__res[v];
  if (op === '!=' && /^[1-4]$/.test(v)) return 'it is not the case that ' + labels.__res[v];
  return '';
}
