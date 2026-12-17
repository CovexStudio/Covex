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
    if (m[1] !== undefined) out.push({ t: 'n', v: Number(m[1]) });
    else if (m[2] !== undefined) out.push({ t: 'id', v: m[2] });
    else if (m[3] !== undefined && m[3].trim()) out.push({ t: 'op', v: m[3] });
  }
  return out;
}

// A linear form: { k: constant, terms: Map(name -> coefficient) }.
const lin = (k = 0, terms = new Map()) => ({ k, terms });
const isConst = (a) => a.terms.size === 0;
function add(a, b, s = 1) {
  const terms = new Map(a.terms);
  for (const [n, c] of b.terms) terms.set(n, (terms.get(n) || 0) + s * c);
  for (const [n, c] of terms) if (Math.abs(c) < 1e-12) terms.delete(n);
  return lin(a.k + s * b.k, terms);
}
function scale(a, f) {
  const terms = new Map();
  for (const [n, c] of a.terms) terms.set(n, c * f);
  return lin(a.k * f, terms);
}

function parse(src) {
  const toks = tokenize(String(src || ''));
  let i = 0;
  const peek = () => toks[i];
  const expr = () => {
    let a = term();
    while (peek() && peek().t === 'op' && (peek().v === '+' || peek().v === '-')) {
      const op = toks[i++].v;
      a = add(a, term(), op === '-' ? -1 : 1);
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
        if (!isConst(b) || b.k === 0) throw new Error('not linear');
        a = scale(a, 1 / b.k);
      }
    }
    return a;
  };
  const factor = () => {
    const t = toks[i++];
    if (!t) throw new Error('end');
    if (t.t === 'n') return lin(t.v);
    if (t.t === 'id') return lin(0, new Map([[t.v, 1]]));
    if (t.v === '-') return scale(factor(), -1);
    if (t.v === '(') { const a = expr(); if (!peek() || peek().v !== ')') throw new Error('paren'); i++; return a; }
    throw new Error('token');
  };
  const out = expr();
  if (i !== toks.length) throw new Error('rest');
  return out;
}

function num(n) {
  const r = Math.round(n * 10000) / 10000;
  return Number.isInteger(r) ? String(r) : String(r).replace(/0+$/, '');
}

function termText(name, c) {
  const who = nameWords(name);
  const a = Math.abs(c);
  if (Math.abs(a - 1) < 1e-12) return who;
  if (Number.isInteger(a) && a <= 10) return (a === 2 ? 'twice ' : a + ' times ') + who;
  return num(a * 100) + ' percent of ' + who;
}

/** The amount in plain English, or '' for an empty expression. */
export function plainAmount(expr) {
  const src = String(expr ?? '').trim();
  if (!src) return '';
  let f;
  try { f = parse(src); } catch { f = null; }
  if (!f) {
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
  if (f.k) parts.push({ neg: f.k < 0, text: Math.abs(f.k) >= 1000 ? kasText(BigInt(Math.round(Math.abs(f.k)))) : num(Math.abs(f.k)) });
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
