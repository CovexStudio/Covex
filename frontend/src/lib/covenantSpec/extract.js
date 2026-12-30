// covenantSpec/extract.js (, 2026-11-26).
// Turns SilverScript source into a structured spec: contract, constructor, state, constants,
// every entry (spend path) with who may call it, its conditions, time locks and outputs, and
// the bounds the code enforces. Nothing here is typed by Covex: every word is derived from the
// source text, and the only free text is the author's own comments in that source
// (lines that start with "// @covex key: text" are read as named annotations).
// Pure function, no I/O, runs in Node (build time generator) and in the browser (third party
// source verification), so the same reader produces every Details panel.

import { DAA_ANCHOR as CLOCK_ANCHOR, daaClockBase, formatNumber, formatUtcEstimate, msOfDaa } from '../daa.js';
import { analyze } from './analyze.js';
import { entryGates } from './scriptOps.js';

const SPEC_SCHEMA = 'covex-covenant-spec/1';

// A fixed reading of the network clock (2026-12-02 21:34 UTC), so a DAA score in a rule reads as a
// date without a network call and the same source always gives the same words. A score at or below
// it has already been reached; a later one is an estimate from the measured block rate.
export const DAA_ANCHOR = CLOCK_ANCHOR;

/** "DAA score 700,000,000 (about 14 Mar 2027, 02:11 UTC)" for an on-chain DAA score. Never sompi.
 *  Same conversion as every deadline on the site (lib/daa.js msOfDaa, from the live tip once read). */
export function daaScoreText(value, anchor = null) {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return `DAA score ${value}`;
  const base = anchor || daaClockBase();
  const head = `DAA score ${formatNumber(n)}`;
  if (n <= base.daa) return `${head} (already reached on the network)`;
  const utc = formatUtcEstimate(msOfDaa(n, base));
  return utc ? `${head} (${utc})` : head;
}

function stripComments(src) {
  // Replace comments by spaces of the same length so offsets stay valid.
  let out = '';
  let i = 0;
  const n = src.length;
  while (i < n) {
    const c = src[i];
    const d = src[i + 1];
    if (c === '/' && d === '/') {
      while (i < n && src[i] !== '\n') { out += ' '; i += 1; }
    } else if (c === '/' && d === '*') {
      while (i < n && !(src[i] === '*' && src[i + 1] === '/')) { out += src[i] === '\n' ? '\n' : ' '; i += 1; }
      out += '  '; i += 2;
    } else if (c === '"') {
      out += c; i += 1;
      while (i < n && src[i] !== '"') { out += src[i]; i += 1; }
      if (i < n) { out += '"'; i += 1; }
    } else { out += c; i += 1; }
  }
  return out;
}

function matchClose(text, open) {
  const pairs = { '(': ')', '{': '}', '[': ']' };
  const want = pairs[text[open]];
  let depth = 0;
  for (let i = open; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === text[open]) depth += 1;
    else if (ch === want) { depth -= 1; if (depth === 0) return i; }
  }
  return -1;
}

function lineOf(src, offset) {
  let l = 1;
  for (let i = 0; i < offset && i < src.length; i += 1) if (src[i] === '\n') l += 1;
  return l;
}

const squash = (s) => String(s || '').replace(/\s+/g, ' ').trim();

/** Comment lines directly above line `line` (1 based), nearest last, stopping at code or a blank. */
function commentAbove(lines, line) {
  const got = [];
  for (let i = line - 2; i >= 0; i -= 1) {
    const t = lines[i].trim();
    if (t.startsWith('//')) got.unshift(t.replace(/^\/\/+\s?/, ''));
    else break;
  }
  return got;
}

function trailingComment(lines, line) {
  const t = lines[line - 1] || '';
  const k = t.indexOf('//');
  return k >= 0 ? t.slice(k + 2).trim() : '';
}

function splitTop(text, sep = ',') {
  const parts = [];
  let depth = 0;
  let cur = '';
  for (const ch of text) {
    if ('([{'.includes(ch)) depth += 1;
    if (')]}'.includes(ch)) depth -= 1;
    if (ch === sep && depth === 0) { parts.push(cur); cur = ''; } else cur += ch;
  }
  if (cur.trim()) parts.push(cur);
  return parts.map((p) => p.trim()).filter(Boolean);
}

function parseParams(text) {
  return splitTop(text).map((p) => {
    const m = p.match(/^(.*\S)\s+([A-Za-z_]\w*)$/);
    return m ? { type: squash(m[1]), name: m[2] } : { type: '', name: p };
  });
}

/** Every call `name(...)` inside text, with its argument text. */
function findCalls(text, name) {
  const out = [];
  const re = new RegExp(`\\b${name}\\s*\\(`, 'g');
  let m;
  while ((m = re.exec(text))) {
    const open = m.index + m[0].length - 1;
    const close = matchClose(text, open);
    if (close < 0) break;
    out.push({ at: m.index, args: text.slice(open + 1, close), end: close });
    re.lastIndex = close;
  }
  return out;
}

const SOMPI_PER_KAS = 100000000n;

export function kasOfSompi(v) {
  if (typeof v === 'number' && !Number.isSafeInteger(v)) return '';
  if (!['string', 'number', 'bigint'].includes(typeof v) || !/^-?\d{1,20}$/.test(String(v))) return '';
  const n = BigInt(v);
  const a = n < 0n ? -n : n;
  const fraction = String(a % SOMPI_PER_KAS).padStart(8, '0').replace(/0+$/, '');
  return (n < 0n ? '-' : '') + (a / SOMPI_PER_KAS).toLocaleString('en-US') + (fraction ? '.' + fraction : '') + ' KAS';
}

export function durationOfDaa(v) {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return '';
  const s = n / 10;
  if (s < 120) return `about ${Math.round(s)} seconds`;
  const m = s / 60;
  if (m < 120) return `about ${Math.round(m)} minutes`;
  const h = m / 60;
  if (h < 72) return `about ${Math.round(h * 10) / 10} hours`;
  return `about ${Math.round((h / 24) * 10) / 10} days`;
}

/** A readable name for an identifier: x_pk -> "X key", owner_pk -> "owner key". */
export function humanName(id, role) {
  const s = String(id || '');
  if (/^init_/.test(s)) return humanName(s.slice(5), role);
  // Explain the verified message role without promoting a constructor label to an identity.
  if (role === 'price' || /^(?:price_signer|price_source|feed|attestor)(?:_|$)/i.test(s)) {
    if (/(_pk|pk_)/i.test(s) || /key/i.test(s)) return visitorWords('price signer key');
    if (/_sig|sig_/i.test(s) || /signature/i.test(s)) return visitorWords('price signer signature');
    if (/round/i.test(s)) return visitorWords('price round');
    return visitorWords('price signer');
  }
  if (role === 'message') return visitorWords('message verification key');
  const ix = s.match(/^([A-Za-z_]\w*)\[([A-Za-z_]\w*|\d+)\]$/);
  if (ix) return `key in the ${humanName(ix[1])} list at ${/^\d+$/.test(ix[2]) ? `position ${ix[2]}` : humanName(ix[2])}`;
  const base = s
    .replace(/_pk$/i, ' key').replace(/^pk_/, 'key ').replace(/_sig$/i, ' signature')
    .replace(/_e8$/i, ' (USD x 1e8)').replace(/_daa$/i, ' (DAA)').replace(/_bps$/i, ' (basis points)')
    .replace(/_/g, ' ');
  return visitorWords(/^[xo] key$/i.test(base) ? `${base[0].toUpperCase()} player key` : base);
}

function constantMeaning(name, value) {
  const v = Number(value);
  if (!Number.isFinite(v)) return '';
  if (/FEE|CAP|GAS|RESERVE|UNIT|SOMPI|VALUE|STAKE|PRICE|TICKET|DUST|MIN_OUT|FLOOR/.test(name) && v >= 1000) return kasOfSompi(v);
  if (/WINDOW|DAA|INTERVAL|CLOCK|TIMEOUT|DAY|HOUR|WEEK|DELAY|GRACE|PERIOD/.test(name)) return `${v.toLocaleString('en-US')} DAA, ${durationOfDaa(v)}`;
  return '';
}

/** Phase labels from a comment like "phase: 0 waiting, 1 live, 2 finished". */
function phaseLabels(src) {
  const m = src.match(/\/\/\s*phase\s*:\s*([^\n]+)/i);
  if (!m) return {};
  const out = {};
  for (const part of m[1].split(/[,;]\s*(?=\d)/)) {
    const k = part.match(/^\s*(\d+)\s*(?:=\s*)?(.+)$/);
    if (k) out[k[1]] = k[2].trim().replace(/[.,;]+$/, '');
  }
  return out;
}

// ---- words for one condition --------------------------------------------------------------

function keyOf(expr) {
  const e = squash(expr);
  const m = e.match(/^pubkey\((.+)\)$/);
  return m ? keyOf(m[1]) : e.replace(/^byte\[32\]\(byte\[\]\((.+)\)\)$/, '$1');
}

function phaseText(v, labels) {
  return labels[v] ? `${v} (${labels[v]})` : v;
}

function amountText(expr, ctx) {
  const e = squash(expr);
  if (/^\d+$/.test(e)) {
    const n = Number(e);
    return n >= 1000 ? `${e} sompi (${kasOfSompi(n)})` : e;
  }
  if (ctx.constants[e] !== undefined) {
    const meaning = constantMeaning(e, ctx.constants[e]);
    return meaning ? `${e} (${meaning})` : e;
  }
  return sideWords(e, ctx, true) ?? e;
}

const constWords = (id) => String(id).toLowerCase().replace(/_/g, ' ');

/** A DAA score named by a number or a constant of the code, as score plus UTC estimate. */
function daaTargetText(expr, ctx) {
  const e = squash(expr);
  if (/^\d+$/.test(e)) return daaScoreText(e);
  if (ctx.constants[e] !== undefined && /^\d+$/.test(String(ctx.constants[e]))) return `${constWords(e)} (${daaScoreText(ctx.constants[e])})`;
  return humanName(e) === e ? e : humanName(e);
}

/** A tx.time target: a date("...") literal, a unix time in milliseconds or seconds, or a named value. */
function timeTargetText(expr, ctx) {
  const e = squash(expr);
  let m;
  if ((m = e.match(/^date\(\s*"([^"]+)"\s*\)$/))) {
    const ms = Date.parse(/[zZ]|[+-]\d\d:?\d\d$/.test(m[1]) ? m[1] : `${m[1]}Z`);
    return Number.isFinite(ms) ? `${new Date(ms).toISOString().slice(0, 16).replace('T', ' ')} UTC` : m[1];
  }
  const raw = /^\d+$/.test(e) ? e : (ctx.constants[e] !== undefined && /^\d+$/.test(String(ctx.constants[e])) ? String(ctx.constants[e]) : '');
  if (raw) {
    const n = Number(raw);
    const ms = n > 1e12 ? n : n * 1000;
    const when = `${new Date(ms).toISOString().slice(0, 16).replace('T', ' ')} UTC`;
    return raw === e ? when : `${constWords(e)} (${when})`;
  }
  return `the time in ${humanName(e)}`;
}

/** An age in DAA (how long a coin has waited), never sompi. */
function ageText(expr, ctx) {
  const e = squash(expr);
  if (/^\d+$/.test(e)) return `${formatNumber(e)} DAA, ${durationOfDaa(e)}`;
  if (ctx.constants[e] !== undefined && /^\d+$/.test(String(ctx.constants[e]))) return `${e} (${formatNumber(ctx.constants[e])} DAA, ${durationOfDaa(ctx.constants[e])})`;
  return `${e} DAA`;
}

const CMP_WORDS = { '==': 'is exactly', '!=': 'is not', '>=': 'is at least', '<=': 'is at most', '>': 'is more than', '<': 'is less than' };
const MONEY_NAME = /value|amount|fee|price|stake|sompi|pot|balance|cap|floor|reserve|ticket|unit|dust/i;

/** Split text at a top level operator (not inside brackets), or null. */
function splitAtTop(text, op) {
  const parts = []; let depth = 0; let cur = '';
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if ('([{'.includes(ch)) depth += 1;
    if (')]}'.includes(ch)) depth -= 1;
    if (depth === 0 && text.startsWith(op, i)) { parts.push(cur); cur = ''; i += op.length - 1; } else cur += ch;
  }
  parts.push(cur);
  return parts.length > 1 ? parts.map((x) => x.trim()) : null;
}

const SAFE_EXPR = /^[A-Za-z0-9_\s+\-*/%().[\]]+$/;

/** An arithmetic side of a rule in words, or null when it holds code this reader does not translate. */
function sideWords(expr, ctx, money) {
  const e = squash(expr);
  if (!e || !SAFE_EXPR.test(e)) return null;
  const re = /tx\.(outputs|inputs)\[(\d+)\]\.value|tx\.daa|this\.ageDaa|\d+|[A-Za-z_]\w*|[-+*/%()]|\s+/g;
  const toks = e.match(re);
  if (!toks || toks.join('') !== e) return null;
  const words = [];
  for (let i = 0; i < toks.length; i += 1) {
    const t = toks[i];
    let m;
    if (/^\s+$/.test(t)) continue;
    if ((m = t.match(/^tx\.(outputs|inputs)\[(\d+)\]\.value$/))) words.push(`${m[1] === 'outputs' ? 'output' : 'input'} ${m[2]}'s value`);
    else if (t === 'tx.daa') words.push('the network clock');
    else if (t === 'this.ageDaa') words.push("this coin's age");
    else if (/^\d+$/.test(t)) words.push(money && Number(t) >= 1000 ? kasOfSompi(t) : t);
    else if (/^[A-Za-z_]\w*$/.test(t)) {
      if (toks[i + 1] === '(' || /^(tx|this)$/.test(t)) return null;
      const meaning = ctx.constants[t] !== undefined ? constantMeaning(t, ctx.constants[t]) : '';
      const isConst = ctx.constants[t] !== undefined;
      words.push(isConst ? (meaning ? `${constWords(t)} (${meaning})` : constWords(t)) : humanName(t));
    } else if (t === '+') words.push('plus');
    else if (t === '-') words.push('minus');
    else if (t === '*') words.push('times');
    else if (t === '/') words.push('divided by');
    else if (t === '%') words.push('modulo');
    else return null; // parentheses and anything else stay in the raw rule
  }
  return words.join(' ');
}

function moneyish(expr, ctx) {
  const e = squash(expr);
  if (/\.value\b/.test(e)) return true;
  return (e.match(/[A-Za-z_]\w*/g) || []).some((id) => MONEY_NAME.test(id) || (ctx.constants[id] !== undefined && MONEY_NAME.test(id)));
}

/** Words for a compare rule such as a == b or tx.outputs[0].value + FEE_CAP >= value_in, or null. */
function compareWords(e, ctx) {
  const m = e.match(/^(.+?)\s*(==|!=|>=|<=|>|<)\s*(.+)$/);
  if (!m || /(==|!=|>=|<=|>|<)/.test(`${m[1]}${m[3]}`.replace(/\([^()]*\)/g, ''))) return null;
  const money = moneyish(m[1], ctx) || moneyish(m[3], ctx);
  const l = sideWords(m[1], ctx, money); const r = sideWords(m[3], ctx, money);
  if (l == null || r == null) return null;
  return { kind: 'compare', text: `${l} ${CMP_WORDS[m[2]]} ${r}` };
}

export function wordsFor(expr, ctx) {
  const e = squash(expr);
  let m;
  const L = ctx.phases || {};
  if ((m = e.match(/^checkSig\(\s*(\w+)\s*,\s*(.+)\)$/))) return { kind: 'signature', key: keyOf(m[2]), text: `signed with the ${humanName(keyOf(m[2]))}` };
  if ((m = e.match(/^checkMsgSig\(\s*(\w+)\s*,\s*(.+),\s*(pubkey\(.+\)|\w+)\s*\)$/))) return { kind: 'oracle', key: keyOf(m[3]), text: `carries a message signed by the ${humanName(keyOf(m[3]), 'message')} (checked on chain)` };
  if ((m = e.match(/^checkSigEcdsa\(\s*(\w+)\s*,\s*(.+)\)$/))) return { kind: 'signature', key: keyOf(m[2]), text: `signed with the ${humanName(keyOf(m[2]))} (ECDSA)` };
  if ((m = e.match(/^tx\.time\s*(>=|>|<=|<)\s*(.+)$/))) {
    const late = m[1].startsWith('>');
    return { kind: late ? 'timelock' : 'deadline', text: `only ${late ? 'once' : 'before'} the network time reaches ${timeTargetText(m[2], ctx)}`, value: m[2], time: true };
  }
  if ((m = e.match(/^tx\.daa\s*(>=|>)\s*(.+)$/))) return { kind: 'timelock', text: `only once the network clock reaches ${daaTargetText(m[2], ctx)}`, value: m[2], strict: m[1] === '>' };
  if ((m = e.match(/^tx\.daa\s*(<=|<)\s*(.+)$/))) return { kind: 'deadline', text: `only before the network clock reaches ${daaTargetText(m[2], ctx)}`, value: m[2] };
  if ((m = e.match(/^this\.ageDaa\s*(>=|>)\s*(.+)$/))) return { kind: 'timelock', text: `only after this coin has waited ${/^\d+$/.test(m[2]) ? `${m[2]} DAA, ${durationOfDaa(m[2])}` : ctx.constants[m[2]] !== undefined ? amountText(m[2], ctx) : `${m[2]} DAA`}`, value: m[2], strict: m[1] === '>', age: true };
  if ((m = e.match(/^this\.ageDaa\s*(<=|<)\s*(.+)$/))) return { kind: 'deadline', text: `only while this coin is younger than ${ageText(m[2], ctx)}`, value: m[2] };
  if ((m = e.match(/^phase\s*==\s*(\d+)$/))) return { kind: 'phase', text: `phase is ${phaseText(m[1], L)}`, value: m[1] };
  if ((m = e.match(/^phase\s*==\s*(\d+)\s*\|\|\s*phase\s*==\s*(\d+)$/))) return { kind: 'phase', text: `phase is ${phaseText(m[1], L)} or ${phaseText(m[2], L)}` };
  if ((m = e.match(/^tx\.outputs\[(\d+)\]\.scriptPubKey\s*==\s*byte\[\]\(new ScriptPubKeyP2PK\((.+)\)\)$/))) return { kind: 'pays', index: Number(m[1]), key: keyOf(m[2]), text: `output ${m[1]} pays the ${humanName(keyOf(m[2]))}` };
  if ((m = e.match(/^tx\.inputs\[(\d+)\]\.scriptPubKey\s*==\s*byte\[\]\(new ScriptPubKeyP2PK\((.+)\)\)$/))) return { kind: 'input', text: `input ${m[1]} comes from the ${humanName(keyOf(m[2]))}` };
  if ((m = e.match(/^tx\.outputs\[(\d+)\]\.value\s*(==|>=|<=|>|<)\s*(.+)$/))) {
    const op = { '==': 'exactly', '>=': 'at least', '<=': 'at most', '>': 'more than', '<': 'less than' }[m[2]];
    return { kind: 'amount', text: `output ${m[1]} carries ${op} ${amountText(m[3], ctx)}` };
  }
  if ((m = e.match(/^tx\.inputs\[(\d+)\]\.value\s*(==|>=|<=|>|<)\s*(.+)$/))) {
    const op = { '==': 'exactly', '>=': 'at least', '<=': 'at most', '>': 'more than', '<': 'less than' }[m[2]];
    return { kind: 'amount', text: `input ${m[1]} brings ${op} ${amountText(m[3], ctx)}` };
  }
  if ((m = e.match(/^OpAuthOutputCount\(this\.activeInputIndex\)\s*==\s*(\d+)$/))) {
    const k = Number(m[1]);
    return k === 0 ? { kind: 'ends', text: 'the covenant ends here: no coin continues it' } : { kind: 'continues', text: `exactly ${k} coin${k > 1 ? 's' : ''} continue${k > 1 ? '' : 's'} the covenant` };
  }
  if ((m = e.match(/^OpAuthOutputIdx\(this\.activeInputIndex,\s*(\d+)\)\s*==\s*(\d+)$/))) return { kind: 'continues', text: `the continuing covenant coin is output ${m[2]}` };
  if ((m = e.match(/^OpCovInputCount\((\w+)\)\s*==\s*(\d+)$/))) return { kind: 'guard', text: `exactly ${m[2]} coin${m[2] === '1' ? '' : 's'} of this covenant ${m[2] === '1' ? 'is' : 'are'} spent together` };
  if ((m = e.match(/^this\.activeInputIndex\s*==\s*(\d+)$/))) return { kind: 'guard', text: `this covenant coin is input ${m[1]}` };
  if ((m = e.match(/^tx\.(inputs|outputs)\.length\s*(==|>=|<=)\s*(\d+)(?:\s*\|\|\s*tx\.\1\.length\s*==\s*(\d+))?$/))) {
    const op = { '==': '', '>=': 'at least ', '<=': 'at most ' }[m[2]];
    return { kind: 'guard', text: `the transaction has ${op}${m[3]}${m[4] ? ` or ${m[4]}` : ''} ${m[1]}` };
  }
  if (/blake2b\(/.test(e) && /commit/.test(e)) return { kind: 'reveal', text: 'the revealed secret hashes (blake2b) to the stored commitment' };
  if ((m = e.match(/^(\w+)\s*>=\s*(-?\w+)\s*&&\s*\1\s*<=\s*(-?\w+)$/))) return { kind: 'bound', field: m[1], min: m[2], max: m[3], text: `${humanName(m[1])} is between ${amountText(m[2], ctx)} and ${amountText(m[3], ctx)}` };
  if ((m = e.match(/^(\w+)\s*>=\s*(-?\w+)\s*&&\s*\1\s*<\s*(-?\w+)$/))) return { kind: 'bound', field: m[1], min: m[2], maxExcl: m[3], text: `${humanName(m[1])} is at least ${amountText(m[2], ctx)} and below ${amountText(m[3], ctx)}` };
  if ((m = e.match(/^(\w+)_ok\s*==\s*1$/))) return { kind: 'helper', text: `the ${m[1].replace(/_/g, ' ')} check passes` };
  if ((m = e.match(/^byte\[\]\((\w+)\)\s*!=\s*byte\[\]\((\w+)\)$/))) return { kind: 'guard', text: `${humanName(m[1])} is not the ${humanName(m[2])}` };
  const either = splitAtTop(e, '||');
  const both = either ? null : splitAtTop(e, '&&');
  const parts = either || both;
  if (parts && parts.every((x) => x.length)) {
    const sub = parts.map((x) => wordsFor(x, ctx));
    if (sub.every((x) => x.kind !== 'check')) return { kind: either ? 'either' : 'all', text: sub.map((x) => x.text).join(either ? ' or ' : ' and ') };
  }
  const cmp = compareWords(e, ctx);
  if (cmp) return cmp;
  if ((m = e.match(/^(!?)\s*([A-Za-z_]\w*)$/))) return { kind: 'flag', text: `${humanName(m[2])} is ${m[1] ? 'false' : 'true'}` };
  return { kind: 'check', text: 'a custom rule written in the code (open Raw rule to read it)', raw: e };
}

// ---- contract structure -------------------------------------------------------------------

function parseStateUpdate(args) {
  // validateOutputState(i, State { a: x, b: y }) -> index + fields that change.
  const m = args.match(/^\s*(\d+)\s*,\s*State\s*\{([\s\S]*)\}\s*$/);
  if (!m) return null;
  const fields = {};
  for (const part of splitTop(m[2])) {
    const k = part.indexOf(':');
    if (k > 0) fields[part.slice(0, k).trim()] = squash(part.slice(k + 1));
  }
  const changed = Object.entries(fields).filter(([k, v]) => v !== k).map(([k, v]) => ({ field: k, value: v }));
  return { index: Number(m[1]), changed };
}

function parseFunction(code, src, lines, start, ctx) {
  const head = code.slice(start).match(/^(entry|function)\s+([A-Za-z_]\w*)\s*\(/);
  if (!head) return null;
  const open = start + head[0].length - 1;
  const close = matchClose(code, open);
  const params = parseParams(code.slice(open + 1, close));
  const brace = code.indexOf('{', close);
  const end = matchClose(code, brace);
  const ret = squash(code.slice(close + 1, brace)).replace(/^:\s*/, '');
  const body = code.slice(brace + 1, end);
  const line = lineOf(src, start);
  const requires = findCalls(body, 'require').map((r) => ({ code: squash(r.args), line: lineOf(src, brace + 1 + r.at), ...wordsFor(r.args, ctx) }));
  const states = [];
  const lit = /\bState\s*\{/g;
  let sm;
  while ((sm = lit.exec(body))) {
    const b0 = body.indexOf('{', sm.index);
    const b1 = matchClose(body, b0);
    const before = body.slice(Math.max(0, sm.index - 40), sm.index);
    const im = before.match(/validateOutputState\s*\(\s*(\d+)\s*,\s*$/);
    const u = parseStateUpdate(`${im ? im[1] : 0}, ${body.slice(sm.index, b1 + 1)}`);
    if (u) states.push({ ...u, index: im ? u.index : null });
    lit.lastIndex = b1;
  }
  for (const c of findCalls(body, 'validateOutputStateWithTemplate')) {
    const a = splitTop(c.args);
    states.push({ index: /^\d+$/.test(a[0]) ? Number(a[0]) : a[0], changed: [], template: a[4] || a[a.length - 1] || 'template' });
  }
  const vars = [];
  const vre = /(?:^|[;{}\n])\s*(int|bool|byte\[\d*\]|byte\[\]|pubkey|bytes)\s+([A-Za-z_]\w*)\s*=\s*([^;]+);/g;
  let vm;
  while ((vm = vre.exec(body))) vars.push({ name: vm[2], type: vm[1], expr: squash(vm[3]) });
  const tuple = /\(([^()]*)\)\s*=\s*([A-Za-z_]\w*)\s*\(/g;
  const calls = new Set();
  let tm;
  while ((tm = tuple.exec(body))) calls.add(tm[2]);
  for (const f of ctx.functionNames) if (new RegExp(`\\b${f}\\s*\\(`).test(body)) calls.add(f);
  return {
    name: head[2],
    entry: head[1] === 'entry',
    params,
    returns: ret,
    line,
    end_line: lineOf(src, end),
    notes: commentAbove(lines, line),
    requires,
    state_updates: states,
    values: vars,
    calls: [...calls].filter((c) => c !== head[2]),
    branches: (body.match(/\bif\s*\(/g) || []).length,
    _end: end,
  };
}

function annotationsOf(src) {
  const out = {};
  const re = /\/\/\s*@covex\s+([\w.-]+)\s*:\s*([^\n]+)/g;
  let m;
  while ((m = re.exec(src))) out[m[1]] = (out[m[1]] ? `${out[m[1]]} ` : '') + m[2].trim();
  return out;
}

/** Walk helper calls so an entry knows every key, clock and oracle check it really runs. */
function closure(fn, byName, seen = new Set()) {
  if (seen.has(fn.name)) return [];
  seen.add(fn.name);
  let all = fn.requires.map((r) => ({ ...r, via: fn.name }));
  for (const c of fn.calls) if (byName[c]) all = all.concat(closure(byName[c], byName, seen));
  return all;
}

function describeEntry(fn, byName, ctx) {
  const all = closure(fn, byName);
  const sigKeys = [...new Set(all.filter((r) => r.kind === 'signature').map((r) => r.key))];
  const oracleKeys = [...new Set(all.filter((r) => r.kind === 'oracle').map((r) => r.key))];
  const sigParams = fn.params.filter((p) => /^sig$/.test(p.type)).map((p) => p.name);
  const keyless = !sigKeys.length && !sigParams.length;
  const timelocks = all.filter((r) => r.kind === 'timelock' || r.kind === 'deadline').map((r) => r.text);
  const phases = all.filter((r) => r.kind === 'phase' && r.via === fn.name).map((r) => r.text);
  const pays = all.filter((r) => r.kind === 'pays').map((r) => r.text);
  const ends = all.some((r) => r.kind === 'ends' && r.via === fn.name);
  const continues = fn.state_updates.length > 0 || all.some((r) => r.kind === 'continues' && r.via === fn.name);
  const keyWord = (k) => { const h = humanName(k); return /key$/.test(h) ? h : `${h} key`; };
  const funders = [...new Set(all.filter((r) => r.kind === 'input' && r.via === fn.name).map((r) => r.text.replace(/^input \d+ comes from the /, '')))];
  const who = keyless
    ? (funders.length
      ? `No covenant key is checked. The extra coin must come from the ${funders.join(' or ')}, so that wallet signs its own coin.`
      : 'Anyone can send this. No key is needed (keyless); the conditions below are all the chain checks.')
    : `Needs a signature from the ${sigKeys.map(keyWord).join(' or ') || sigParams.join(', ')}.`;
  const when = [...phases, ...timelocks];
  const effect = [];
  const helperStates = fn.calls.flatMap((c) => (byName[c] ? byName[c].state_updates.filter((u) => u.template) : []));
  for (const s of [...fn.state_updates, ...helperStates]) {
    const out = s.index === null || s.index === undefined ? 'the next covenant coin' : `output ${s.index}`;
    if (s.template) effect.push(`${out} becomes a coin of the linked covenant whose code id is ${humanName(s.template)}`);
    else if (s.changed.length) effect.push(`${out} continues the covenant with ${s.changed.map((c) => `${c.field} = ${c.value}`).join(', ')}`);
    else effect.push(`${out} continues the covenant with the same state`);
  }
  effect.push(...pays);
  if (ends) effect.push('the covenant ends: every coin leaves it');
  return { who, keyless, signer_keys: sigKeys, oracle_keys: oracleKeys, when, effect: [...new Set(effect)], continues, ends };
}

// ---- who may send an entry, from the parsed code (analyze.js) ------------------------------

/** "the buyer key" for one declared name. */
export function keyName(id) {
  const h = humanName(id);
  return `the ${/key$/i.test(h) ? h : `${h} key`}`;
}

function orList(list) {
  const l = [...new Set(list.filter(Boolean))];
  return l.length > 1 ? `${l.slice(0, -1).join(', ')} or ${l[l.length - 1]}` : l[0] || '';
}

function andList(list) {
  const l = [...new Set(list.filter(Boolean))];
  return l.length > 1 ? `${l.slice(0, -1).join(', ')} and ${l[l.length - 1]}` : l[0] || '';
}

/** Names in a condition, as words: "turn == 1" reads as "turn". */
function condWords(c) {
  const ids = [...new Set((String(c || '').match(/[A-Za-z_]\w*/g) || []).filter((x) => !/^(tx|this|true|false|byte|int|pubkey|sig|datasig|bool)$/.test(x)))];
  return andList(ids.map((x) => humanName(x)));
}

function keysOf(s) {
  if (s.list) return `a key from the ${humanName(s.list)} list`;
  return orList(s.keys.map(keyName));
}

/** "Needs valid signatures from at least 3 of the 5 keys in the keys list." `needValue` fills in a constructor value. */
export function thresholdWho(t, needValue = null) {
  const n = t.need != null ? t.need : (needValue != null && /^-?\d+$/.test(String(needValue)) ? Number(needValue) : null);
  const code = t.needCode || t.need_code || '';
  const pool = t.list ? `the ${t.total} keys in the ${humanName(t.list)} list` : `${t.total} checks against ${orList((t.keys || []).map(keyName))}`;
  if (n != null) return `Needs valid signatures from at least ${n} of ${pool}${needValue != null && t.need == null ? ` (${humanName(code)} is ${n})` : ''}.`;
  return `Needs valid signatures from at least as many of ${pool} as the value ${humanName(code)} sets.`;
}

const GATE_TAG = {
  sig: 'Needs a signature',
  threshold: 'Needs several signatures',
  member: 'Needs a signature and a proof',
  'signed-data': 'Needs signed data',
  proof: 'Needs a proof',
  secret: 'Needs matching data',
  partial: 'Signature on some paths',
  unknown: 'Read the code',
  open: 'Anyone can send it',
};

const VERIFIER = (v) => (/^g16\.|groth16/i.test(v) ? 'Groth16 zero knowledge proof' : /^r0\.g16/.test(v) ? 'RISC Zero Groth16 proof' : /^r0\./.test(v) ? 'RISC Zero proof' : 'proof');

function messageWords(list) {
  const keys = orList(list.flatMap((m) => m.keys.map(keyName)));
  const over = andList(list.flatMap((m) => m.over).map((x) => humanName(x)));
  const n = list.reduce((a, m) => a + (m.times || 1), 0);
  const picked = list.some((m) => m.choice) ? ' (the sender picks which key)' : '';
  // Keys a helper picks from a number the sender gives read as one of the listed keys.
  return `${n > 1 ? `${n} messages, each signed by ${keys}${picked}` : `a message signed by ${keys}${picked}`}${over ? `, covering ${over}` : ''}`;
}

/**
 * Entry fields from the analyzer facts. With no facts (the entry could not be read) the entry is
 * marked as not understood, never as open to anyone.
 */
function entryFromFacts(f, d, ctx) {
  if (!f) {
    return {
      gate: 'unknown',
      tag: GATE_TAG.unknown,
      keyless: false,
      who: 'Covex could not read this entry, so it cannot say who may send it. Read the code before you rely on it.',
      also: [],
    };
  }
  const fixed = f.sigs.filter((x) => !x.caller && !x.counted);
  const must = fixed.filter((x) => !x.conditional);
  const algo = (list) => (list.some((x) => x.algo === 'ecdsa') ? ' (ECDSA)' : '');
  const also = [];
  let who = '';
  switch (f.gate) {
    case 'threshold': {
      const t = f.threshold;
      who = thresholdWho(t);
      break;
    }
    case 'sig': {
      const listed = must.filter((x) => x.list || x.times > 1);
      if (listed.length) who = `Needs ${listed.reduce((n, x) => n + x.times, 0)} signatures, one for each check against ${orList(listed.map(keysOf))}${algo(listed)}.`;
      else if (must.length > 1) who = `Needs signatures from ${andList(must.map(keysOf))}${algo(must)}.`;
      else if (must.length === 1) who = `Needs a signature from ${keysOf(must[0])}${algo(must)}${must[0].choice ? `, depending on ${condWords(must[0].choice)}` : ''}.`;
      else who = `Needs a signature from ${orList(fixed.map(keysOf))}${algo(fixed)}${f.branches.length ? `, depending on ${condWords(f.branches.join(' '))}` : ''}.`;
      break;
    }
    case 'member': {
      const caller = f.sigs.find((x) => x.caller);
      const m = f.merkle[0];
      const inSet = m && caller && m.leaf?.some((x) => caller.keys.includes(x));
      who = `Needs a signature from a key the sender names${m ? `, and a Merkle proof that ${inSet ? 'this key' : 'the given data'} belongs to the set committed in ${humanName(m.root)}` : ''}${f.secrets.length && !m ? `, and data whose ${f.secrets[0].hash} hash equals the stored ${humanName(f.secrets[0].target)}` : ''}.`;
      break;
    }
    case 'signed-data':
      who = `Anyone can send this, but it must carry ${messageWords(f.messages)}. The chain checks each signature against the key written into the contract.`;
      break;
    case 'proof':
      who = `Anyone can send this, but only with a valid ${VERIFIER(f.proofs[0].verifier)} that the chain checks${f.proofs[0].inputs.length ? ` against ${andList(f.proofs[0].inputs.map((x) => humanName(x)))}` : ''}.`;
      break;
    case 'secret':
      who = `Anyone can send this if they show data whose ${f.secrets[0].hash} hash equals the stored ${humanName(f.secrets[0].target)}.`;
      break;
    case 'partial': {
      const keys = orList([...fixed, ...f.sigs.filter((x) => x.caller)].map(keysOf).concat(f.messages.flatMap((m) => m.keys.map(keyName))));
      who = `Only some ways through this entry check a signature${keys ? ` (from ${keys})` : ''}${f.branches.length ? `, depending on ${condWords(f.branches.join(' '))}` : ''}. The other ways need no key. Read the code to see which is which.`;
      break;
    }
    case 'unknown':
      who = 'Covex could not work out from the code who may send this, so it does not say. Read the code before you rely on it.';
      break;
    default:
      who = d.keyless && /extra coin must come from/.test(d.who) ? d.who : 'Anyone can send this. No key is needed (keyless); the conditions below are all the chain checks.';
  }
  // "It must also" lines only for checks every way through the entry makes.
  const always = (list) => list.filter((x) => !x.conditional);
  const msgs = always(f.messages); const prf = always(f.proofs); const mk = always(f.merkle); const sec = always(f.secrets);
  // A Merkle check behind an if/else on both sides is still always made: one of the stored roots.
  const mkAll = mk.length ? mk : (f.merkle.length > 1 && f.gate === 'sig' && f.branches.length ? f.merkle : []);
  if (f.gate !== 'signed-data' && f.gate !== 'unknown' && msgs.length) also.push(`It must also carry ${messageWords(msgs)}.`);
  if (f.gate !== 'proof' && f.gate !== 'unknown' && prf.length) also.push(`It must also carry a valid ${VERIFIER(prf[0].verifier)}.`);
  if (f.gate !== 'member' && f.gate !== 'unknown' && mkAll.length) also.push(`It must also carry a Merkle proof against ${orList(mkAll.map((m) => `the stored ${humanName(m.root)}`))}${mk.length ? '' : `, depending on ${condWords(f.branches.join(' '))}`}.`);
  if (f.gate !== 'secret' && f.gate !== 'member' && f.gate !== 'unknown' && sec.length) also.push(`It must also show data whose hash equals ${orList([...new Set(sec.map((x) => x.target))].map((x) => `the stored ${humanName(x)}`))}.`);
  if (f.script && f.script.read === true && f.script.agrees === false) also.push('The compiled script and the source do not agree on which signatures or proofs this entry checks.');
  const keyless = ['open', 'signed-data', 'proof', 'secret'].includes(f.gate);
  const signers = f.gate === 'threshold' ? f.threshold.keys : [...new Set(fixed.flatMap((x) => x.keys))];
  const oracles = [...new Set(f.messages.filter((m) => !m.caller).flatMap((m) => m.keys))];
  const when = [...(d.when || [])];
  return {
    gate: f.gate,
    tag: GATE_TAG[f.gate] || GATE_TAG.unknown,
    keyless,
    who: noDash(also.length ? `${who} ${also.join(' ')}` : who),
    also,
    signer_keys: signers,
    oracle_keys: oracles,
    threshold: f.threshold ? { need: f.threshold.need, need_code: f.threshold.needCode, total: f.threshold.total, keys: f.threshold.keys, list: f.threshold.list || null } : null,
    proofs: f.proofs.map((x) => ({ verifier: x.verifier, inputs: x.inputs })),
    script: f.script,
    when,
    effect: [...new Set([...(d.effect || []), ...childWords(f, d)])],
  };
}

/** Coins this entry makes: more coins of this covenant (a family), or coins of another contract. */
function childWords(f) {
  const out = [];
  const same = f.children.filter((c) => c.kind === 'same-code');
  if (same.length > 1) out.push(`it makes ${same.length} coins of this same covenant (outputs ${same.map((c) => c.index).join(' and ')}), each with its own state, so the covenant grows into a family of coins`);
  for (const o of f.outputs.filter((x) => x.kind === 'same-script')) out.push(`output ${o.index} is locked by this same script again`);
  for (const o of f.outputs.filter((x) => x.kind === 'pays' && x.keys?.length > 1)) out.push(`output ${o.index} pays ${orList(o.keys.map(keyName))}${o.choice ? `, depending on ${condWords(o.choice)}` : ''}`);
  return out;
}

function featureText(spec) {
  const f = {};
  const words = (list) => (list.length > 1 ? `${list.slice(0, -1).join(', ')} or ${list[list.length - 1]}` : list[0] || '');
  const fieldNames = new Set([...spec.fields.map((x) => x.name), ...spec.params.map((x) => x.name)]);
  const entries = new Set(spec.entries.map((e) => e.name));
  const has = (n) => fieldNames.has(n) || fieldNames.has(`init_${n}`);
  if ((has('commit') && has('salt')) || /blake2b\([^)]*secret/.test(spec._code)) {
    f.randomness = {
      method: 'commit reveal',
      text: `The opener locks in blake2b(secret) as commit when the covenant is made. The joiner adds a salt of their own. ${entries.has('reveal') ? 'The reveal entry shows the secret; the chain checks it matches the commit and draws the result from blake2b(secret || salt). ' : ''}${entries.has('forfeit') ? 'If the opener never reveals in time, anyone can send forfeit and the joiner wins, so hiding the secret never helps.' : ''}`.trim(),
      annotation: spec.annotations.randomness || '',
    };
  } else if (spec.annotations.randomness) f.randomness = { method: 'author note', text: spec.annotations.randomness };
  const oracleKeys = [...new Set(spec.entries.flatMap((e) => e.oracle_keys))];
  if (oracleKeys.length) {
    f.oracle = {
      keys: oracleKeys,
      text: `Some spends must carry a message signed by ${words(oracleKeys.map((k) => keyName(k)))}. The chain checks that signature against the key written into the contract and refuses a message without it. Whoever holds that key decides what it signs, so check who holds it before you rely on it.`,
    };
  }
  const feeField = [...fieldNames].find((n) => /fee_bps$/.test(n));
  if (feeField) {
    const b = spec.bounds.find((x) => /fee_bps$/.test(x.field));
    const ownerEntries = spec.entries.filter((e) => /owner|creator|withdraw|fee/.test(e.name) && !e.keyless);
    f.fee = {
      field: feeField,
      bounds: b ? { min: b.min, max: b.max } : null,
      text: `${b ? `The fee is ${Number(b.min) / 100}% to ${Number(b.max) / 100}% of the covenant value, fixed when the covenant is made and checked by the code. ` : ''}The fee stays inside the covenant coin; ${ownerEntries.length ? `only the ${[...new Set(ownerEntries.flatMap((e) => e.signer_keys))].map(humanName).join(' or ')} can take it out, through ${ownerEntries.map((e) => e.name).join(', ')}.` : 'no entry pays it to anyone else.'}`,
      entries: ownerEntries.map((e) => e.name),
    };
  }
  return f;
}

/**
 * extractSpec(source) -> spec object.
 * Throws only when no contract header is found.
 */
export function extractSpec(source, opts = {}) {
  const src = String(source || '').replace(/\r\n/g, '\n');
  const code = stripComments(src);
  const lines = src.split('\n');
  const pragma = (code.match(/pragma\s+silverscript\s+([^;]+);/) || [])[1] || '';
  const hm = code.match(/\bcontract\s+([A-Za-z_]\w*)\s*\(/);
  if (!hm) throw new Error('no contract header found');
  const contract = hm[1];
  const pOpen = hm.index + hm[0].length - 1;
  const pClose = matchClose(code, pOpen);
  const params = parseParams(code.slice(pOpen + 1, pClose)).map((p) => {
    const ln = lineOf(src, code.indexOf(p.name, pOpen));
    return { ...p, note: trailingComment(lines, ln) };
  });
  const bOpen = code.indexOf('{', pClose);
  const bClose = matchClose(code, bOpen);
  const contractLine = lineOf(src, hm.index);
  const header = commentAbove(lines, contractLine).filter((l) => !/^@covex/.test(l) && !/^phase\s*:/i.test(l));
  const ctx = { constants: {}, phases: phaseLabels(src), functionNames: [] };
  const fields = [];
  const constants = [];
  const fnStarts = [];
  let i = bOpen + 1;
  let depth = 0;
  let stmt = i;
  while (i < bClose) {
    const ch = code[i];
    if (depth === 0) {
      const rest = code.slice(i, i + 12);
      if (/^(entry|function)\s/.test(rest) && /[\s;{}]/.test(code[i - 1])) {
        fnStarts.push(i);
        const brace = code.indexOf('{', matchClose(code, code.indexOf('(', i)));
        i = matchClose(code, brace) + 1;
        stmt = i;
        continue;
      }
      if (/^struct\s/.test(rest)) {
        const brace = code.indexOf('{', i);
        i = matchClose(code, brace) + 1;
        stmt = i;
        continue;
      }
    }
    if (ch === '{' || ch === '(') depth += 1;
    if (ch === '}' || ch === ')') depth -= 1;
    if (ch === ';' && depth === 0) {
      const s = squash(code.slice(stmt, i));
      const ln = lineOf(src, stmt + (code.slice(stmt, i).length - code.slice(stmt, i).trimStart().length));
      const note = [...commentAbove(lines, ln), trailingComment(lines, ln)].filter(Boolean).join(' ');
      let m;
      if ((m = s.match(/^(.+?)\s+constant\s+([A-Za-z_]\w*)\s*=\s*(.+)$/))) {
        constants.push({ type: m[1], name: m[2], value: m[3], meaning: constantMeaning(m[2], m[3]), note, line: ln });
        ctx.constants[m[2]] = m[3];
      } else if ((m = s.match(/^(.+?)\s+([A-Za-z_]\w*)\s*=\s*(.+)$/))) {
        fields.push({ type: m[1], name: m[2], init: m[3], note, line: ln });
      }
      stmt = i + 1;
    }
    i += 1;
  }
  ctx.functionNames = fnStarts.map((s) => (code.slice(s).match(/^(?:entry|function)\s+([A-Za-z_]\w*)/) || [])[1]).filter(Boolean);
  const fns = fnStarts.map((s) => parseFunction(code, src, lines, s, ctx)).filter(Boolean);
  const byName = Object.fromEntries(fns.map((f) => [f.name, f]));
  const unitFields = new Set();
  const unitConst = constants.find((c) => c.name === 'UNIT');
  if (unitConst) {
    const re = /\b([a-z_]\w*)\s*\*\s*UNIT\b/g;
    let m;
    while ((m = re.exec(code))) unitFields.add(m[1]);
  }
  const bounds = [];
  for (const f of fns) {
    for (let r of f.requires) {
      if (r.kind === 'bound' && !bounds.some((b) => b.field === r.field)) {
        const num = (v) => (ctx.constants[v] !== undefined ? Number(ctx.constants[v]) : Number(v));
        r = { ...r, min: String(num(r.min)), max: r.max ? String(num(r.max)) : r.max, maxExcl: r.maxExcl ? String(num(r.maxExcl)) : r.maxExcl };
        const unit = unitFields.has(r.field) ? { sompi_per: Number(unitConst.value), text: `units of ${kasOfSompi(unitConst.value)}` } : null;
        const kas = unit ? { min: kasOfSompi(Number(r.min) * unit.sompi_per), max: r.max ? kasOfSompi(Number(r.max) * unit.sompi_per) : '' } : null;
        bounds.push({ field: r.field, min: r.min, max: r.max || r.maxExcl, max_exclusive: !r.max, in: f.name, unit, kas, text: r.text });
      }
    }
  }
  // Who may send each entry comes from the parsed code and, when given, the compiled script.
  let gates = opts.gates || null;
  if (!gates && opts.compiled?.script_hex) { try { gates = entryGates(opts.compiled.script_hex, opts.compiled.entries || {}); } catch { gates = null; } }
  let analysis = null;
  try { analysis = analyze(src, { gates }); } catch { analysis = null; }
  const entries = fns.filter((f) => f.entry).map((f) => {
    const d = describeEntry(f, byName, ctx);
    const { _end, ...rest } = f;
    return { ...rest, ...d, ...entryFromFacts(analysis?.entries?.[f.name] || null, d, ctx) };
  });
  const helpers = fns.filter((f) => !f.entry).map(({ _end, ...rest }) => rest);
  const spec = {
    schema: SPEC_SCHEMA,
    contract,
    pragma,
    header,
    annotations: annotationsOf(src),
    params,
    fields,
    constants,
    phases: ctx.phases,
    entries,
    helpers,
    bounds,
    lines: lines.length,
    _code: code,
  };
  spec.features = featureText(spec);
  delete spec._code;
  return spec;
}

export function noDash(t) {
  return visitorWords(String(t || '').replace(/\s*[\u2013\u2014]\s*/g, ', '));
}

/* * copy rule: visitor text never says template; code ids and contract code instead. */
export function visitorWords(t) {
  return String(t || '')
    .replace(/no live game/gi, 'no live entries')
    .replace(/\btemplate[ _]hash(es)?\b/gi, (m, p) => `code id${p ? 's' : ''}`)
    .replace(/\btemplates\b/gi, 'contract codes')
    .replace(/\btemplate\b/gi, 'contract code');
}

/** A plain language summary generated from the spec (and registry facts when given). */
/**
 * The creator's own words about the contract: the comment above the contract header or a
 * `// @covex summary:` line, cleaned for reading. Covex shows it only under a label that says the
 * creator wrote it, never as part of its own explanation (owner rule, details stream 2026-12-10).
 */
export function creatorNote(spec) {
  let lead = spec?.annotations?.summary || '';
  if (!lead) {
    // authoring metadata (worker names, owner message ids, dates) is not a rule; leave it out
    const text = (spec?.header || []).join(' ')
      .replace(/\s*\([^)]*(grokbot\d*|owner t\d+u|\bt\d+u\b|\d{4}-\d{2}-\d{2})[^)]*\)/gi, '')
      .replace(/\s+/g, ' ').replace(/^\s*Covex\s+(?=[a-z])/i, '').replace(/^\s*([a-z])/, (m, c) => c.toUpperCase());
    // A board encoding or formula (Square = row * 8 + col. 0 empty, 1 player one man,...) is
    // for the code, not the plain note.
    const sentences = text.split(/(?<=[.!?])\s+(?=[A-Z0-9])/).filter((x) => !/[=*]/.test(x) && !/^\d+ [a-z][^,.]*,\s*\d+ [a-z]/i.test(x));
    for (const x of sentences) { if ((lead + x).length > 420 && lead) break; lead += `${x} `; }
  }
  // A step name written in code (check_in:) reads as words (check in:). Authoring asides in
  // brackets without a number and version tags (v9) are for the code. Stake reads as deposit.
  lead = lead.replace(/\s*\([^()0-9]*\)/g, '').replace(/\s+v\d+\b/g, '').replace(/\bstake(s?)\b/gi, (m, s) => `deposit${s}`).replace(/\s+([.,;])/g, '$1');
  return lead.trim() ? noDash(lead.trim().replace(/\b[a-z]+(?:_[a-z]+)+\b/g, (m) => m.replace(/_/g, ' ')).replace(/([.!?]\s+)([a-z])/g, (m, a, c) => a + c.toUpperCase())) : '';
}

const GATE_GROUPS = [
  ['sig', 'needs a key', 'need a key'],
  ['threshold', 'needs several signatures', 'need several signatures'],
  ['member', 'needs a signature and a proof', 'need a signature and a proof'],
  ['signed-data', 'needs signed data', 'need signed data'],
  ['proof', 'needs a proof', 'need a proof'],
  ['secret', 'needs matching data', 'need matching data'],
  ['partial', 'needs a key on some paths', 'need a key on some paths'],
  ['open', 'can be sent by anyone', 'can be sent by anyone'],
  ['unknown', 'could not be read by Covex', 'could not be read by Covex'],
];

/**
 * A plain language summary that Covex writes from the code alone (and registry facts when given).
 * It never includes the creator's comments: see creatorNote for those.
 */
export function summarize(spec, facts = {}) {
  const e = spec.entries || [];
  const out = [];
  const plural = (n, one, many) => (n === 1 ? one : many);
  // TestVault reads as Test vault: the contract name without code casing.
  const plainName = (n) => String(n || 'The contract').replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/_/g, ' ').replace(/ (\w)/g, (m, c) => ' ' + c.toLowerCase());
  const words = (list) => list.map((n) => String(n).replace(/_/g, ' ')).join(', ');
  const gateOf = (x) => x.gate || (x.keyless ? 'open' : 'sig');
  const clauses = [];
  for (const [g, one, many] of GATE_GROUPS) {
    const names = e.filter((x) => gateOf(x) === g).map((x) => x.name);
    if (names.length) clauses.push(`${names.length === e.length && e.length > 1 ? 'all' : names.length} ${plural(names.length, one, many)} (${words(names)})`);
  }
  const joined = clauses.length > 2 ? `${clauses.slice(0, -1).join(', ')} and ${clauses[clauses.length - 1]}` : clauses.join(' and ');
  if (e.length) out.push(`${plainName(spec.contract)} has ${e.length} ${plural(e.length, 'way', 'ways')} to spend its coin${clauses.length ? `: ${joined}` : ''}.`);
  const th = e.filter((x) => x.threshold);
  for (const x of th) out.push(`${x.name.replace(/_/g, ' ')} ${x.who.replace(/^Needs/, 'needs')}`);
  if (spec.features?.fee) out.push(spec.features.fee.text);
  if (facts.fee_bps != null) out.push(`This one keeps a fixed ${Number(facts.fee_bps) / 100}% fee.`);
  if (spec.features?.randomness) out.push(`Randomness: ${spec.features.randomness.method}.`);
  if (spec.features?.oracle) out.push(spec.features.oracle.text);
  const proofs = e.filter((x) => x.gate === 'proof').map((x) => x.name);
  if (proofs.length) out.push(`A zero knowledge proof is checked on chain in ${words(proofs)}.`);
  const locks = e.filter((x) => x.when.some((w) => /network clock|network time|waited/.test(w))).map((x) => x.name);
  if (locks.length) out.push(`Time locks apply to ${words(locks)}.`);
  const unread = e.filter((x) => x.gate === 'unknown').map((x) => x.name);
  if (unread.length) out.push(`Covex could not tell who may send ${words(unread)}. Read the code for ${plural(unread.length, 'it', 'them')}.`);
  out.push('Kaspa checks every rule above on every spend. Nobody can move the coin outside these paths or change a rule.');
  return out;
}

export { SPEC_SCHEMA, stripComments };


// 2026-11-30: a source header may describe an entry that this compiled
// version does not have (the KAS Jan 1, 2027 event has no owner entry, yet its header
// says the owner key may claim). A summary line must never promise a path the
// script lacks, so those sentences are dropped unless an owner or claim entry exists.
const OWNER_CLAIM_SENTENCE = /[^.]*\bowner key may claim\b[^.]*\.(\s*[^.]*\b1 percent of the coin\.)?(\s*That entry does not set the result\.)?/gi;
export function dropUnbackedOwnerClaim(lines, entries) {
  const list = Array.isArray(lines) ? lines : [];
  const names = (Array.isArray(entries) ? entries : []).map((e) => String(e?.name || e || ''));
  if (names.some((n) => /owner|claim/i.test(n))) return list;
  return list
    .map((line) => String(line ?? '').replace(OWNER_CLAIM_SENTENCE, '').replace(/\s{2,}/g, ' ').trim())
    .filter(Boolean);
}
