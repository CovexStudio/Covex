import { parse, code } from './covenantSpec/silverParse.js';
import { analyze } from './covenantSpec/analyze.js';

const SAME_SPK = /scriptPubKey\s*==\s*tx\.inputs\[\s*this\.activeInputIndex\s*\]\.scriptPubKey|tx\.inputs\[\s*this\.activeInputIndex\s*\]\.scriptPubKey\s*==|activeScriptPubKey|activeBytecode/;
const GAME_WORDS = /forfeit|resign|surrender|concede|quit|abort|abandon|leave|cancel|withdraw|timeout|time_out|claim|refund|kick|close/i;
const MOVE_WORDS = /^(move|play|join|open|enter|take_seat|seat|turn|drop|place|step|commit|reveal)/i;

const merge = (a, b) => (a === 'all' && b === 'all' ? 'all' : a === 'none' && b === 'none' ? 'none' : 'some');

const SELF_SPK = /^tx\.inputs\[\s*this\.activeInputIndex\s*\]\.scriptPubKey$/;

function exprKeeps(e, ctx) {
  if (!e) return false;
  const t = code(e);
  if (/\bvalidateOutputState\s*\(/.test(t) || SAME_SPK.test(t)) return true;
  for (const a of ctx.alias) if (new RegExp('scriptPubKey\\s*==\\s*' + a + '\\b|\\b' + a + '\\s*==\\s*tx\\.outputs').test(t)) return true;
  return false;
}

function textOf(body, fns, depth, acc) {
  for (const st of body || []) {
    for (const e of [st.e, st.c, ...(st.list || [])]) {
      if (!e) continue;
      try { acc.push(code(e)); } catch { void 0; }
      if (e.t === 'call' && fns[e.fn] && depth < 8) textOf(fns[e.fn].body, fns, depth + 1, acc);
    }
    if (st.then) textOf(st.then, fns, depth, acc);
    if (st.els) textOf(st.els, fns, depth, acc);
    if (st.body) textOf(st.body, fns, depth, acc);
  }
  return acc;
}

function walk(body, ctx, depth) {
  let best = 'none';
  for (const st of body || []) {
    let k = 'none';
    if (st.s === 'require') k = exprKeeps(st.e, ctx) ? 'all' : 'none';
    else if (st.s === 'call') {
      const x = st.e;
      if (exprKeeps(x, ctx)) k = 'all';
      else if (x && x.t === 'call' && ctx.fns[x.fn] && depth < 8) k = walk(ctx.fns[x.fn].body, ctx, depth + 1);
    } else if (st.s === 'return') k = ctx.stateful && st.list.some((e) => e && e.t === 'struct') ? 'all' : 'none';
    else if (st.s === 'block') k = walk(st.body, ctx, depth);
    else if (st.s === 'if') k = merge(walk(st.then, ctx, depth), walk(st.els || [], ctx, depth));
    else if (st.s === 'for') k = walk(st.body, ctx, depth) === 'none' ? 'none' : 'some';
    else if ((st.s === 'let' || st.s === 'assign') && st.e && SELF_SPK.test(code(st.e))) ctx.alias.add(st.name);
    else if ((st.s === 'let' || st.s === 'assign' || st.s === 'tuple' || st.s === 'destructure') && st.e && st.e.t === 'call' && ctx.fns[st.e.fn] && depth < 8) k = walk(ctx.fns[st.e.fn].body, ctx, depth + 1);
    if (k === 'all') return 'all';
    if (k === 'some') best = 'some';
  }
  return best;
}

export function covenantLife(source) {
  let c = null;
  try { c = parse(String(source || '')); } catch { c = null; }
  if (!c || !c.functions) return { ok: false, entries: [], issues: [] };
  let facts = {};
  try { facts = analyze(String(source || '')).entries || {}; } catch { facts = {}; }
  const fns = Object.fromEntries(c.functions.map((f) => [f.name, f]));
  const isCov = /#\[\s*covenant/.test(String(source || '')) || (c.fields || []).length > 0;
  const entries = c.functions.filter((f) => f.entry).map((f) => {
    const stateful = isCov || (f.attrs || []).some((a) => /covenant/.test(a));
    const keeps = walk(f.body, { fns, stateful, alias: new Set() }, 0);
    const fx = facts[f.name] || {};
    const gate = fx.gate || 'unknown';
    const text = textOf(f.body, fns, 0, []).join('\n');
    const pays = (fx.outputs || []).length > 0 || (fx.children || []).length > 0 || /tx\.outputs\[[^\]]+\]\.scriptPubKey\s*==|==\s*tx\.outputs\[[^\]]+\]\.scriptPubKey/.test(text);
    const group = /OpCovInputCount|OpCovInputIdx|readInputStateWithTemplate|OpAuthOutputCount\([^)]*\)\s*>/.test(text);
    const anyone = gate === 'open' || gate === 'partial';
    return { name: f.name, line: f.line, keeps, gate, anyone, pays, group };
  });
  const keepers = entries.filter((e) => e.keeps !== 'none').length;
  const issues = [];
  for (const e of entries) {
    if (e.keeps === 'all') continue;
    const game = GAME_WORDS.test(e.name) || MOVE_WORDS.test(e.name);
    const ends = e.keeps === 'none' ? 'ends the covenant' : 'ends the covenant on some paths';
    if (e.anyone && !e.pays && !e.group) {
      issues.push({ entry: e.name, line: e.line, level: 'error', text: e.name + ' ' + ends + ', anyone can call it and no output is fixed. One spend can take the whole balance. Keep it going with validateOutputState, or require a signature and fix where the coins go.' });
    } else if (game && keepers > 0 && !e.group) {
      issues.push({ entry: e.name, line: e.line, level: 'warn', text: e.name + ' ' + ends + ' with no next output carrying the same script. If this covenant holds the event, the event is spent and gone after it. Keep the event in its own covenant that continues, and end only the game.' });
    } else if (e.anyone && !e.group) {
      issues.push({ entry: e.name, line: e.line, level: 'warn', text: e.name + ' ' + ends + ' and anyone can call it. Check that its outputs and its time lock decide where every coin goes.' });
    }
  }
  return { ok: true, entries, issues, keepers };
}

export function lifeLabel(e) {
  if (e.keeps === 'all') return 'Keeps the covenant';
  if (e.keeps === 'some') return 'Keeps it on some paths';
  return 'Ends the covenant';
}
