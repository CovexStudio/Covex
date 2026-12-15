// covenantSpec/silverParse.js (Covenant Creator, details stream, owner t298u t300u, 2026-12-10).
// A full parser for SilverScript source, written from the pinned compiler's grammar
// (silverscript.pest). The Details explainer reads what a covenant does from this tree, never
// from one-line text shapes. Pure, no I/O, runs in Node and the browser. When a part of the
// source cannot be read, parse() still returns every function it could read and lists the rest
// in `errors`, so the explainer can say plainly what it could not tell.

const BUILTIN_TYPES = new Set(['int', 'temporal', 'bool', 'string', 'pubkey', 'sig', 'datasig', 'byte']);
const UNITS = new Set(['litras', 'grains', 'kas', 'seconds', 'minutes', 'hours', 'days', 'weeks']);

export function tokenize(src) {
  const s = String(src || '');
  const out = [];
  let i = 0;
  const n = s.length;
  while (i < n) {
    const c = s[i];
    if (c === '/' && s[i + 1] === '/') { while (i < n && s[i] !== '\n') i += 1; continue; }
    if (c === '/' && s[i + 1] === '*') { const e = s.indexOf('*/', i + 2); i = e < 0 ? n : e + 2; continue; }
    if (/\s/.test(c)) { i += 1; continue; }
    const at = i;
    if (c === '"') {
      let j = i + 1;
      while (j < n && s[j] !== '"' && s[j] !== '\n') j += s[j] === '\\' ? 2 : 1;
      out.push({ k: 'str', v: s.slice(i + 1, j), at });
      i = j + 1;
      continue;
    }
    if (c === '0' && (s[i + 1] === 'x' || s[i + 1] === 'X')) {
      let j = i + 2;
      while (j < n && /[0-9a-fA-F]/.test(s[j])) j += 1;
      out.push({ k: 'hex', v: s.slice(i + 2, j).toLowerCase(), at });
      i = j;
      continue;
    }
    if (/[0-9]/.test(c)) {
      let j = i;
      while (j < n && /[0-9_]/.test(s[j])) j += 1;
      if ((s[j] === 'e' || s[j] === 'E') && /[0-9]/.test(s[j + 1] || '')) { j += 1; while (j < n && /[0-9_]/.test(s[j])) j += 1; }
      const raw = s.slice(i, j).replace(/_/g, '');
      out.push({ k: 'num', v: raw, at });
      i = j;
      continue;
    }
    if (/[A-Za-z_]/.test(c)) {
      let j = i;
      while (j < n && /[A-Za-z0-9_]/.test(s[j])) j += 1;
      out.push({ k: 'id', v: s.slice(i, j), at });
      i = j;
      continue;
    }
    const two = s.slice(i, i + 2);
    if (['==', '!=', '<=', '>=', '&&', '||', '#['].includes(two)) { out.push({ k: 'op', v: two, at }); i += 2; continue; }
    out.push({ k: 'op', v: c, at });
    i += 1;
  }
  out.push({ k: 'eof', v: '', at: n });
  return out;
}

class Parser {
  constructor(src) {
    this.src = String(src || '');
    this.t = tokenize(this.src);
    this.p = 0;
  }
  peek(o = 0) { return this.t[Math.min(this.p + o, this.t.length - 1)]; }
  is(v, o = 0) { const x = this.peek(o); return x.v === v && (x.k === 'op' || x.k === 'id'); }
  eat(v) {
    const x = this.peek();
    if (v !== undefined && !(x.v === v && (x.k === 'op' || x.k === 'id'))) this.fail(`expected "${v}"`);
    this.p += 1;
    return x;
  }
  ident() { const x = this.peek(); if (x.k !== 'id') this.fail('expected a name'); this.p += 1; return x.v; }
  fail(msg) {
    const x = this.peek();
    const line = this.src.slice(0, x.at).split('\n').length;
    const e = new Error(`${msg} at line ${line}`);
    e.line = line;
    throw e;
  }
  lineAt(at) { return this.src.slice(0, at).split('\n').length; }

  // ---- types ----
  isTypeStart(o = 0) {
    const x = this.peek(o);
    return x.k === 'id';
  }
  type() {
    const base = this.ident();
    let t = base;
    while (this.is('[')) {
      this.eat('[');
      let size = '';
      if (!this.is(']')) size = this.eat().v;
      this.eat(']');
      t += `[${size}]`;
    }
    return t;
  }
  /** Try to read `type name` at the cursor without consuming on failure. */
  tryTypedName() {
    const save = this.p;
    try {
      const ty = this.type();
      while (this.is('constant')) this.eat('constant');
      if (this.peek().k === 'id' && !['as'].includes(this.peek().v)) {
        const name = this.ident();
        return { type: ty, name };
      }
    } catch { /* not a declaration */ }
    this.p = save;
    return null;
  }

  // ---- contract ----
  contract() {
    if (this.is('pragma')) { while (!this.is(';') && this.peek().k !== 'eof') this.eat(); this.eat(';'); }
    const at = this.peek().at;
    this.eat('contract');
    const name = this.ident();
    const params = this.params();
    this.eat('{');
    const c = { name, params, fields: [], constants: [], structs: [], functions: [], errors: [], line: this.lineAt(at) };
    while (!this.is('}') && this.peek().k !== 'eof') {
      const start = this.p;
      try {
        this.item(c);
      } catch (e) {
        c.errors.push({ message: e.message, line: e.line || this.lineAt(this.t[start].at) });
        this.p = start;
        this.skipItem();
      }
    }
    return c;
  }
  skipItem() {
    // Skip to the end of the current top level item: a `;` at depth 0, or a closing brace block.
    let depth = 0;
    while (this.peek().k !== 'eof') {
      const x = this.eat();
      if (x.v === '{') depth += 1;
      else if (x.v === '}') { depth -= 1; if (depth <= 0) { if (depth < 0) this.p -= 1; return; } }
      else if (x.v === ';' && depth === 0) return;
    }
  }
  params() {
    this.eat('(');
    const out = [];
    while (!this.is(')')) {
      const ty = this.type();
      const name = this.ident();
      out.push({ type: ty, name });
      if (this.is(',')) this.eat(',');
      else break;
    }
    this.eat(')');
    return out;
  }
  item(c) {
    const at = this.peek().at;
    const attrs = [];
    while (this.is('#[')) {
      this.eat('#[');
      let depth = 1; let text = '';
      while (depth > 0 && this.peek().k !== 'eof') { const x = this.eat(); if (x.v === '[') depth += 1; if (x.v === ']') depth -= 1; if (depth > 0) text += x.v; }
      attrs.push(text);
    }
    if (this.is('struct')) {
      this.eat('struct');
      const name = this.ident();
      this.eat('{');
      const fields = [];
      while (!this.is('}')) { const ty = this.type(); const n = this.ident(); this.eat(';'); fields.push({ type: ty, name: n }); }
      this.eat('}');
      c.structs.push({ name, fields });
      return;
    }
    if (this.is('entry') || this.is('function')) {
      const kind = this.eat().v;
      const name = this.ident();
      const params = this.params();
      let returns = [];
      if (this.is(':')) {
        this.eat(':');
        if (this.is('(')) { this.eat('('); while (!this.is(')')) { returns.push(this.type()); if (this.is(',')) this.eat(','); } this.eat(')'); } else returns = [this.type()];
      }
      const body = this.block();
      c.functions.push({ kind, entry: kind === 'entry', name, params, returns, body, attrs, line: this.lineAt(at) });
      return;
    }
    const ty = this.type();
    if (this.is('constant')) {
      this.eat('constant');
      const name = this.ident();
      this.eat('=');
      const value = this.expr();
      this.eat(';');
      c.constants.push({ type: ty, name, value, line: this.lineAt(at) });
      return;
    }
    const name = this.ident();
    this.eat('=');
    const init = this.expr();
    this.eat(';');
    c.fields.push({ type: ty, name, init, line: this.lineAt(at) });
  }

  // ---- statements ----
  block() {
    if (this.is('{')) {
      this.eat('{');
      const out = [];
      while (!this.is('}')) { if (this.peek().k === 'eof') this.fail('unclosed block'); out.push(this.stmt()); }
      this.eat('}');
      return out;
    }
    return [this.stmt()];
  }
  stmt() {
    const at = this.peek().at;
    const line = this.lineAt(at);
    const x = this.peek();
    if (this.is('{')) return { s: 'block', body: this.block(), line };
    if (x.k === 'id' && x.v === 'require' && this.is('(', 1)) {
      this.eat('require'); this.eat('(');
      const e = this.expr();
      let msg = '';
      if (this.is(',')) { this.eat(','); msg = this.eat().v; }
      this.eat(')'); this.eat(';');
      return { s: 'require', e, msg, line, at, end: this.t[this.p - 1].at };
    }
    if (x.k === 'id' && x.v === 'if' && this.is('(', 1)) {
      this.eat('if'); this.eat('(');
      const c = this.expr();
      this.eat(')');
      const then = this.block();
      let els = null;
      if (this.is('else')) { this.eat('else'); els = this.block(); }
      return { s: 'if', c, then, els, line };
    }
    if (x.k === 'id' && x.v === 'for' && this.is('(', 1)) {
      this.eat('for'); this.eat('(');
      const v = this.ident(); this.eat(',');
      const from = this.expr(); this.eat(',');
      const to = this.expr(); this.eat(',');
      const max = this.expr(); this.eat(')');
      const body = this.block();
      return { s: 'for', v, from, to, max, body, line };
    }
    if (x.k === 'id' && x.v === 'return') {
      this.eat('return');
      const list = [];
      if (this.is('(')) {
        // return (a, b) or return (expr)
        const save = this.p;
        this.eat('(');
        const items = [];
        while (!this.is(')')) { items.push(this.expr()); if (this.is(',')) this.eat(','); else break; }
        if (this.is(')') && this.is(';', 1)) { this.eat(')'); list.push(...items); } else { this.p = save; list.push(this.expr()); }
      } else list.push(this.expr());
      this.eat(';');
      return { s: 'return', list, line };
    }
    if (x.k === 'id' && x.v === 'console' && this.is('.', 1)) {
      while (!this.is(';')) this.eat();
      this.eat(';');
      return { s: 'console', line };
    }
    // (type a, type b) = f(...);
    if (this.is('(')) {
      const save = this.p;
      try {
        this.eat('(');
        const binds = [];
        while (!this.is(')')) { const b = this.tryTypedName(); if (!b) throw new Error('no'); binds.push(b); if (this.is(',')) this.eat(','); else break; }
        this.eat(')');
        if (!this.is('=')) throw new Error('no');
        this.eat('=');
        const e = this.expr();
        this.eat(';');
        return { s: 'tuple', binds, e, line };
      } catch { this.p = save; }
    }
    // Name { a: type b } = expr;
    if (x.k === 'id' && this.is('{', 1) && this.peek(2).k === 'id' && this.is(':', 3)) {
      const save = this.p;
      try {
        const sname = this.ident(); this.eat('{');
        const binds = [];
        while (!this.is('}')) { const f = this.ident(); this.eat(':'); const ty = this.type(); const n = this.ident(); binds.push({ field: f, type: ty, name: n }); if (this.is(',')) this.eat(','); }
        this.eat('}'); this.eat('=');
        const e = this.expr(); this.eat(';');
        return { s: 'destructure', struct: sname, binds, e, line };
      } catch { this.p = save; }
    }
    // type a = expr;  or  type a, type b = expr;
    if (x.k === 'id') {
      const save = this.p;
      const d = this.tryTypedName();
      if (d && (this.is('=') || this.is(';') || this.is(','))) {
        if (this.is(',')) {
          this.eat(',');
          const d2 = this.tryTypedName();
          if (d2 && this.is('=')) { this.eat('='); const e = this.expr(); this.eat(';'); return { s: 'tuple', binds: [d, d2], e, line }; }
          this.p = save;
        } else {
          let e = null;
          if (this.is('=')) { this.eat('='); e = this.expr(); }
          this.eat(';');
          return { s: 'let', type: d.type, name: d.name, e, line };
        }
      } else this.p = save;
    }
    // name = expr;
    if (x.k === 'id' && this.is('=', 1)) {
      const name = this.ident(); this.eat('=');
      const e = this.expr(); this.eat(';');
      return { s: 'assign', name, e, line };
    }
    const e = this.expr();
    this.eat(';');
    return { s: 'call', e, line };
  }

  // ---- expressions ----
  expr() { return this.conditional(); }
  conditional() {
    const c = this.binary(0);
    if (this.is('?')) { this.eat('?'); const a = this.expr(); this.eat(':'); const b = this.conditional(); return { t: 'cond', c, a, b }; }
    return c;
  }
  binary(level) {
    const LEVELS = [['||'], ['&&'], ['|'], ['^'], ['&'], ['==', '!='], ['<=', '<', '>=', '>'], ['+', '-'], ['*', '/', '%']];
    if (level >= LEVELS.length) return this.unary();
    let l = this.binary(level + 1);
    while (this.peek().k === 'op' && LEVELS[level].includes(this.peek().v)) {
      const op = this.eat().v;
      const r = this.binary(level + 1);
      l = { t: 'bin', op, l, r };
    }
    return l;
  }
  unary() {
    if (this.is('!') || this.is('-')) {
      const op = this.eat().v;
      return { t: 'un', op, e: this.unary() };
    }
    return this.postfix();
  }
  postfix() {
    let e = this.primary();
    for (;;) {
      if (this.is('[')) { this.eat('['); const i = this.expr(); this.eat(']'); e = { t: 'index', obj: e, i }; continue; }
      if (this.is('.')) {
        this.eat('.');
        const x = this.eat();
        if (x.k === 'num') { e = { t: 'tfield', obj: e, n: Number(x.v) }; continue; }
        if (this.is('(')) { const args = this.args(); e = { t: 'method', obj: e, name: x.v, args }; continue; }
        e = { t: 'member', obj: e, prop: x.v };
        continue;
      }
      if (this.is('as')) { this.eat('as'); e = { t: 'as', e, type: this.type() }; continue; }
      return e;
    }
  }
  args() {
    this.eat('(');
    const out = [];
    while (!this.is(')')) { out.push(this.expr()); if (this.is(',')) this.eat(','); else break; }
    this.eat(')');
    return out;
  }
  primary() {
    const x = this.peek();
    if (x.k === 'num') {
      this.eat();
      let unit = '';
      if (this.peek().k === 'id' && UNITS.has(this.peek().v)) unit = this.eat().v;
      return { t: 'num', v: x.v, unit };
    }
    if (x.k === 'hex') { this.eat(); return { t: 'hex', v: x.v }; }
    if (x.k === 'str') { this.eat(); return { t: 'str', v: x.v }; }
    if (this.is('(')) { this.eat('('); const e = this.expr(); this.eat(')'); return { t: 'paren', e }; }
    if (x.k !== 'id') this.fail(`unexpected "${x.v}"`);
    if (x.v === 'true' || x.v === 'false') { this.eat(); return { t: 'bool', v: x.v === 'true' }; }
    if (x.v === 'new') { this.eat(); const name = this.ident(); return { t: 'new', name, args: this.args() }; }
    if (x.v === 'date' && this.is('(', 1)) { this.eat(); this.eat('('); const s = this.eat().v; this.eat(')'); return { t: 'date', v: s }; }
    // cast: builtin type with optional array suffixes, then (expr)
    if (BUILTIN_TYPES.has(x.v)) {
      const save = this.p;
      const ty = this.type();
      if (this.is('(')) return { t: 'cast', type: ty, args: this.args() };
      if (this.is('{')) { this.eat('{'); const items = []; while (!this.is('}')) { items.push(this.expr()); if (this.is(',')) this.eat(','); else break; } this.eat('}'); return { t: 'array', type: ty, items }; }
      this.p = save;
    }
    // dotted names: tx.daa, this.ageDaa, g16.verify, r0.succinct.sha256.verify, OpX(...)
    this.eat();
    let name = x.v;
    // struct literal Name { a: x }
    if (this.is('{') && (this.is('}', 1) || (this.peek(1).k === 'id' && this.is(':', 2)))) {
      this.eat('{');
      const fields = [];
      while (!this.is('}')) { const k = this.ident(); this.eat(':'); fields.push({ k, v: this.expr() }); if (this.is(',')) this.eat(','); else break; }
      this.eat('}');
      return { t: 'struct', name, fields };
    }
    if ((name === 'g16' || name === 'r0') && this.is('.')) {
      while (this.is('.') && this.peek(1).k === 'id') { this.eat('.'); name += `.${this.eat().v}`; }
    }
    if (this.is('(')) return { t: 'call', fn: name, args: this.args() };
    return { t: 'id', name };
  }
}

/** parse(source) -> { contract, errors }. Never throws for a body error; throws only with no contract. */
export function parse(source) {
  const p = new Parser(source);
  const contract = p.contract();
  return contract;
}

/** Canonical code text of an expression node (for raw rules and keys). */
export function code(e) {
  if (!e) return '';
  switch (e.t) {
    case 'num': return e.unit ? `${e.v} ${e.unit}` : e.v;
    case 'hex': return `0x${e.v}`;
    case 'str': return `"${e.v}"`;
    case 'bool': return e.v ? 'true' : 'false';
    case 'id': return e.name;
    case 'paren': return `(${code(e.e)})`;
    case 'cond': return `${code(e.c)} ? ${code(e.a)} : ${code(e.b)}`;
    case 'bin': return `${code(e.l)} ${e.op} ${code(e.r)}`;
    case 'un': return `${e.op}${code(e.e)}`;
    case 'index': return `${code(e.obj)}[${code(e.i)}]`;
    case 'member': return `${code(e.obj)}.${e.prop}`;
    case 'tfield': return `${code(e.obj)}.${e.n}`;
    case 'method': return `${code(e.obj)}.${e.name}(${e.args.map(code).join(', ')})`;
    case 'as': return `${code(e.e)} as ${e.type}`;
    case 'call': return `${e.fn}(${e.args.map(code).join(', ')})`;
    case 'cast': return `${e.type}(${e.args.map(code).join(', ')})`;
    case 'new': return `new ${e.name}(${e.args.map(code).join(', ')})`;
    case 'date': return `date("${e.v}")`;
    case 'struct': return `${e.name} { ${e.fields.map((f) => `${f.k}: ${code(f.v)}`).join(', ')} }`;
    case 'array': return `${e.type}{${e.items.map(code).join(', ')}}`;
    default: return '?';
  }
}

/** Every node inside an expression, depth first (the node itself first). */
export function walkExpr(e, fn) {
  if (!e || typeof e !== 'object') return;
  fn(e);
  for (const k of ['e', 'c', 'a', 'b', 'l', 'r', 'obj', 'i']) if (e[k] && typeof e[k] === 'object') walkExpr(e[k], fn);
  for (const k of ['args', 'items']) if (Array.isArray(e[k])) e[k].forEach((x) => walkExpr(x, fn));
  if (Array.isArray(e.fields)) e.fields.forEach((f) => walkExpr(f.v, fn));
}
