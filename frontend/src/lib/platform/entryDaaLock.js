// Recover the public-step lock fallback served in the 8abd32de website.
// A supplied lock expression always takes precedence in keeperPlan. This
// helper only reads a direct lower bound in the selected entry's source.
// It neither verifies the source nor determines if a spend is valid.
import { tokenize } from '../covenantSpec/silverParse.js';

const TIME_THRESHOLD = 500000000000n;
const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;

function matching(tokens, start) {
  const close = { '(': ')', '[': ']', '{': '}' };
  const expected = [];
  for (let cursor = start; cursor < tokens.length; cursor++) {
    const token = tokens[cursor];
    if (token.k !== 'op') continue;
    if (close[token.v]) expected.push(close[token.v]);
    else if (token.v === ')' || token.v === ']' || token.v === '}') {
      if (expected.pop() !== token.v) return -1;
      if (!expected.length) return cursor;
    }
  }
  return -1;
}

function splitParams(tokens) {
  const result = [];
  let start = 0;
  for (let i = 0; i < tokens.length; i++) {
    if (tokens[i].k === 'op' && ['(', '[', '{'].includes(tokens[i].v)) {
      const end = matching(tokens, i);
      if (end < 0) return [];
      i = end;
    } else if (tokens[i].k === 'op' && tokens[i].v === ',') {
      result.push(tokens.slice(start, i));
      start = i + 1;
    }
  }
  if (start < tokens.length) result.push(tokens.slice(start));
  return result;
}

function integer(value) {
  if (typeof value === 'bigint') return value;
  if (typeof value === 'number') return Number.isSafeInteger(value) ? BigInt(value) : null;
  return typeof value === 'string' && /^-?\d+$/.test(value) ? BigInt(value) : null;
}

const text = tokens => tokens.map(token => token.v).join('');
const op = (token, value) => token?.k === 'op' && token.v === value;

export function entryDaaLock(project, rule, state) {
  const contract = (project?.record?.contracts || []).find(item => item?.name === rule.contract);
  if (!contract || typeof contract.source !== 'string' || !contract.source.includes('tx')) return 0n;
  try {
    const tokens = tokenize(contract.source).filter(token => token.k !== 'eof');
    const start = tokens.findIndex((token, i) => token.k === 'id' && token.v === 'contract' && i < 12);
    if (start < 0 || !op(tokens[start + 2], '(')) return 0n;
    const ctorEnd = matching(tokens, start + 2);
    if (ctorEnd < 0 || !op(tokens[ctorEnd + 1], '{')) return 0n;

    const bindings = new Map();
    const args = Array.isArray(contract.ctor_args) ? contract.ctor_args : [];
    splitParams(tokens.slice(start + 3, ctorEnd)).forEach((param, i) => {
      const name = param[param.length - 1];
      const arg = args[i];
      if (param.length === 2 && ['int', 'temporal'].includes(param[0].v) && name?.k === 'id' && arg) {
        const value = integer(arg.value ?? arg.data);
        if (value !== null) bindings.set(name.v, value);
      }
    });
    const bodyStart = ctorEnd + 1;
    const bodyEnd = matching(tokens, bodyStart);
    if (bodyEnd < 0) return 0n;
    const functions = [];
    for (let i = bodyStart + 1; i < bodyEnd; i++) {
      const token = tokens[i];
      if (token.k === 'id' && (token.v === 'entry' || token.v === 'function') &&
          tokens[i + 1]?.k === 'id' && op(tokens[i + 2], '(')) {
        const end = matching(tokens, i + 2);
        if (end < 0) return 0n;
        let open = end + 1;
        while (open < bodyEnd && !op(tokens[open], '{')) open++;
        const close = matching(tokens, open);
        if (close < 0) return 0n;
        functions.push({
          kind: token.v, name: tokens[i + 1].v,
          params: splitParams(tokens.slice(i + 3, end)),
          body: tokens.slice(open + 1, close),
        });
        i = close;
      } else if (token.k === 'id' && token.v === 'struct') {
        while (i < bodyEnd && !op(tokens[i], '{')) i++;
        const end = matching(tokens, i);
        if (end < 0) return 0n;
        i = end;
      } else if (token.k === 'id' && ['int', 'temporal'].includes(token.v)) {
        let field = i + 1;
        const constant = tokens[field]?.v === 'constant';
        if (constant) field++;
        const name = tokens[field];
        if (name?.k === 'id' && op(tokens[field + 1], '=')) {
          if (!constant && state && Object.prototype.hasOwnProperty.call(state, name.v)) {
            const value = integer(state[name.v]);
            if (value !== null) bindings.set(name.v, value);
          } else if (constant) {
            let end = field + 2;
            while (end < bodyEnd && !op(tokens[end], ';')) end++;
            const value = evaluate(tokens.slice(field + 2, end), bindings);
            if (value !== null) bindings.set(name.v, value);
          }
        }
      }
    }

    const entries = functions.filter(item => item.kind === 'entry' && item.name === rule.entry);
    if (entries.length !== 1) return 0n;
    const entry = entries[0];
    entry.params.forEach((param, index) => {
      const name = param[param.length - 1];
      if (name?.k !== 'id') return;
      bindings.delete(name.v);
      if (param.length !== 2 || !['int', 'temporal'].includes(param[0].v)) return;
      const arg = (rule.args || [])[index];
      if (typeof arg !== 'string') return;
      let value = integer(arg);
      if (value === null && arg.startsWith('state.') && state) value = integer(state[arg.slice(6)]);
      if (value !== null) bindings.set(name.v, value);
    });

    let lock = 0n;
    const body = entry.body;
    for (let cursor = 0; cursor < body.length; cursor++) {
      const token = body[cursor];
      if (op(token, '{')) {
        const end = matching(body, cursor);
        if (end < 0) return 0n;
        cursor = end;
        continue;
      }
      const previous = body[cursor - 1];
      const direct = !previous || op(previous, ';') || op(previous, '}');
      if (token.k === 'id' && token.v === 'require' && op(body[cursor + 1], '(')) {
        const end = matching(body, cursor + 1);
        if (end < 0) return 0n;
        const expression = body.slice(cursor + 2, end);
        cursor = op(body[end + 1], ';') ? end + 1 : end;
        if (!direct) continue;
        const parts = [];
        let first = 0;
        for (let i = 0; i <= expression.length; i++) {
          if (i < expression.length && expression[i].k === 'op' && ['(', '[', '{'].includes(expression[i].v)) {
            const close = matching(expression, i);
            if (close < 0) return 0n;
            i = close;
          } else if (i === expression.length || op(expression[i], '&&')) {
            parts.push(expression.slice(first, i));
            first = i + 1;
          } else if (op(expression[i], '||')) {
            parts.length = 0;
            break;
          }
        }
        for (const part of parts) {
          const comparisons = part.map((t, i) => t.k === 'op' && ['>=', '>', '<=', '<'].includes(t.v) ? i : -1)
            .filter(i => i >= 0);
          if (comparisons.length !== 1) continue;
          const index = comparisons[0];
          const left = ungroup(part.slice(0, index));
          const right = ungroup(part.slice(index + 1));
          const cmp = part[index].v;
          let bound = null;
          if (text(left) === 'tx.daa' && (cmp === '>=' || cmp === '>')) bound = right;
          else if (text(right) === 'tx.daa' && (cmp === '<=' || cmp === '<')) bound = left;
          if (!bound) continue;
          let score = evaluate(bound, bindings);
          if (score === null) return 0n;
          if (cmp === '>' || cmp === '<') score += 1n;
          if (score < 0n || score >= TIME_THRESHOLD) return 0n;
          if (score > lock) lock = score;
        }
        continue;
      }
      if (token.k === 'id' && (op(body[cursor + 1], '=') || op(body[cursor + 1], '+='))) bindings.delete(token.v);
      if (op(token, '(')) {
        const end = matching(body, cursor);
        if (end > cursor && op(body[end + 1], '=')) {
          for (const name of body.slice(cursor + 1, end)) if (name.k === 'id') bindings.delete(name.v);
        }
      }
    }
    return lock;
  } catch {
    return 0n;
  }
}

function ungroup(tokens) {
  while (tokens.length >= 2 && op(tokens[0], '(') && matching(tokens, 0) === tokens.length - 1) {
    tokens = tokens.slice(1, -1);
  }
  return tokens;
}

function evaluate(tokens, bindings) {
  let index = 0;
  const terms = tokens;
  function atom() {
    const token = terms[index++];
    if (!token) throw Error('missing value');
    let value;
    if (token.k === 'num') value = BigInt(token.v);
    else if (token.k === 'id' && IDENTIFIER.test(token.v) && bindings.has(token.v)) value = bindings.get(token.v);
    else if (op(token, '(')) {
      value = sum();
      if (!op(terms[index++], ')')) throw Error('missing parenthesis');
    } else throw Error('unknown value');
    return value;
  }
  function product() {
    let value = atom();
    while (op(terms[index], '*') || op(terms[index], '/')) {
      const sign = terms[index++].v;
      const next = atom();
      value = sign === '*' ? value * next : value / next;
    }
    return value;
  }
  function sum() {
    let value = product();
    while (op(terms[index], '+') || op(terms[index], '-')) {
      const sign = terms[index++].v;
      const next = product();
      value = sign === '+' ? value + next : value - next;
    }
    return value;
  }
  try {
    if (!terms.length) return null;
    const result = sum();
    return index === terms.length ? result : null;
  } catch {
    return null;
  }
}
