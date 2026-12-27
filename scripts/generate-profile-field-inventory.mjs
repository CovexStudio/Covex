#!/usr/bin/env node
// generate-profile-field-inventory.mjs - phase 0 of the profile track (the honest inventory).
//
// Emits docs/profile/field-inventory.json: every column of every table in the live schema and
// every field the ident resolver can hand back, each classified by WHERE ITS VALUE COMES FROM
// (its provenance) and therefore by how far a profile page may trust it:
//
//   chain-derived      observed from this service's own node (the rpc client)
// covex-derived computed by this service: its clock, its pricing, its generators, its
//                      own indexed rows, a constant or a decision in its code, a schema
//                      default, or a hand-run operator script replaying its own store
//   resolver-attested  arrived over the wire from an external service that the backend
//                      reaches through a *_BASE environment variable, or that an operator
//                      script fetched before writing
// user-supplied arrived in an HTTP request body, path or query string: a stranger chose it
//
// ZERO HAND-WRITTEN ROWS. This script names no table, no column and no resolver field. The
// schema is parsed from migrations and production Rust DDL. Each writer is found by
// parsing every INSERT and UPDATE string literal in backend/src with test code stripped, plus
// the INSERT, UPDATE and psql copy statements inside the operator scripts under deploy/. Each
// written value is traced positionally: through the statement's bind list, to the writer's
// parameters, to its live callers' argument expressions, through local bindings (let,
// assignment, for, if-let, match arms, tuple destructuring, container inserts, static stores)
// and through the bodies of in-tree helper functions, until it reaches something whose
// provenance is STRUCTURAL - an HTTP extractor binding, a parameter or function typed as the
// rpc client, a call into an attestor module's remote function, an async store accessor,
// the clock, a constant, an out-of-tree generator. The attestors are the modules that read a
// *_BASE environment variable. The drift gate (scripts/check-profile-inventory-drift.sh)
// regenerates and byte-compares, then scans THIS file for every table, column and
// resolver-field ident in the committed inventory as a quoted literal, so a hand-written row
// cannot sneak back in.
//
// Four structural rules carry the classification, and each is a claim about code shape, not
// about any particular field:
//   RECEIVER  a method call or field access inherits the provenance of its receiver
//             (item.amount follows item); the call's arguments are lookup keys;
// SOURCE a call into the store (an async fn of db::, anything of sqlx::, pricing::,
// site_config::), the node (wrpc::, a function returning the rpc client), an
//             attestor's remote function, or the clock IS the provenance of its result, and
//             its arguments are keys, not values;
//   VALUES    a macro (including the {ident} captures inside a format string), a constructor,
//             an alternative (unwrap_or and kin), a function from outside the tree, and the
//             selector of a match or an if are transformations of their arguments, so the
//             arguments are values; a plain literal is inert beside a real origin and only
//             speaks alone;
//   DECISION  an in-tree helper is inlined with its arguments; if its body branches (if,
//             match) the service made a decision, which is covex-derived, and that vote joins
//             the arguments' votes.
//
// Precedence is honesty's. A column with several live writers takes the LEAST trusted
// provenance among them, because a stranger who can write a value once has written it. A
// value that cannot be traced to a structural origin is not guessed: the row says "fallback",
// and inside an HTTP handler the fallback is user-supplied, never the reverse. Mislabelling a
// typed string as a chain fact is the failure this track exists to prevent; the opposite
// mistake only costs a classification. A writer that nothing live can reach (not routed, not called
// from main) is listed with reachable=false and does not vote.
//
// Refusal discipline (same as generate-covenant-atlas.mjs):
//   exit 2  a scan input is missing, has unbalanced brackets, or a scan came back empty - CANNOT VERIFY,
// never an inventory built from less (the check rule);
//   exit 1  a cross-check failed (a writer names a column the schema does not declare, a column
//           zero or several modules read the ident-resolver variable) - the inventory is RED,
//           not smaller.
//
// Determinism: no timestamps, no commit stamps, sources LF-normalized, every list sorted or
// in declaration order. Regenerating on an identical tree is byte-identical.
//
// Usage: node scripts/generate-profile-field-inventory.mjs [--root <repo-root>] [--out <file>]
import { readFileSync, writeFileSync, existsSync, readdirSync, mkdirSync, statSync } from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
const argOf = (flag, dflt) => {
  const i = args.indexOf(flag);
  return i >= 0 && args[i + 1] ? args[i + 1] : dflt;
};
const ROOT = path.resolve(argOf('--root', '.'));
const OUT = argOf('--out', path.join(ROOT, 'docs', 'profile', 'field-inventory.json'));

const die = (code, msg) => { console.error(msg); process.exit(code); };
const SOURCES = [];
const read = (rel) => {
  const p = path.join(ROOT, rel);
  if (!existsSync(p)) die(2, `CANNOT VERIFY: scan input missing: ${rel}`);
  if (!SOURCES.includes(rel)) SOURCES.push(rel);
  return readFileSync(p, 'utf8').replace(/\r\n/g, '\n');
};

// The ONE ident-resolver variable this product has. Naming it here is deliberate: the
// inventory must refuse (exit 1) when the tree reads it from zero or from several modules,
// because a second resolver is exactly what the profile track forbids inventing.
const NAME_RESOLVER_ENV = 'KNS_API_BASE';
const MIGRATIONS_REL = 'backend/migrations';
const BACKEND_SRC_REL = 'backend/src';
const MAIN_REL = 'backend/src/main.rs';
const DEPLOY_REL = 'deploy';

// ---- provenance vocabulary ------------------------------------------------------------------

const PROVENANCE = ['chain-derived', 'covex-derived', 'resolver-attested', 'user-supplied'];
const rank = (p) => PROVENANCE.indexOf(p);
/** Code-unit string order: the same on every locale, which localeCompare is not. */
const cmpStr = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
/** The least trusted of a set of provenances (honesty's precedence). */
const leastTrusted = (list) => list.reduce((a, b) => (rank(b) > rank(a) ? b : a), PROVENANCE[0]);

const CLASSES = {
  'chain-derived': {
    trust_label: 'attested by the chain, through this service\'s own node',
    rendering_rule: 'May be labelled as observed on chain. Show the observation time or staleness where the row carries one. Never round into a claim.',
  },
  'covex-derived': {
    trust_label: 'derived by this service: a computation, a decision, a clock, a generator, a constant, a store lookup, a replay of its own store, or a default - not a chain fact',
    rendering_rule: 'Label as derived by this service from its own indexed data. Never present as a chain fact.',
  },
  'resolver-attested': {
    trust_label: 'attested by an external service over the wire: third-party input',
    rendering_rule: 'Escape to the ui_generator standard before rendering and identify the external origin. Never an href, a style, a class, a payment destination, or a replacement for the identifier the profile is keyed by. Absent on any resolver failure - never stale, never guessed.',
  },
  'user-supplied': {
    trust_label: 'typed by a stranger: hostile input',
    rendering_rule: 'Escape to the ui_generator standard, cap the length, and never place it in an href, a style, a class, a payment destination, or where it could replace the identifier the profile is keyed by. Never authoritative for anything.',
  },
};

// ---- Rust lexer-lite --------------------------------------------------------------------------

/** Mark code vs. non-code characters, collect string literals, and pair every ( { [ with its
 *  close. Strings, char literals and comments are non-code, so a brace inside a format string
 *  or a quote in a comment cannot break the pairing. Returns null on unbalanced brackets. */
function analyzeRust(src) {
  const n = src.length;
  const isCode = new Uint8Array(n);
  const strings = [];
  const closeOf = new Map();
  const stacks = { '(': [], '{': [], '[': [] };
  const pairs = { ')': '(', '}': '{', ']': '[' };
  const identBefore = (i) => i > 0 && /[A-Za-z0-9_]/.test(src[i - 1]);
  let i = 0;
  while (i < n) {
    const c = src[i];
    const d = src[i + 1];
    if (c === '/' && d === '/') { const e = src.indexOf('\n', i); i = e < 0 ? n : e; continue; }
    if (c === '/' && d === '*') { const e = src.indexOf('*/', i + 2); i = e < 0 ? n : e + 2; continue; }
    if ((c === 'r' || (c === 'b' && d === 'r')) && !identBefore(i)) {
      let j = c === 'b' ? i + 2 : i + 1;
      let hashes = 0;
      while (src[j] === '#') { hashes++; j++; }
      if (src[j] === '"') {
        const close = '"' + '#'.repeat(hashes);
        const e = src.indexOf(close, j + 1);
        const end = e < 0 ? n : e + close.length;
        strings.push({ start: i, end, text: src.slice(j + 1, e < 0 ? n : e) });
        i = end;
        continue;
      }
    }
    if (c === '"' || (c === 'b' && d === '"' && !identBefore(i))) {
      const s = c === 'b' ? i + 1 : i;
      let j = s + 1;
      let out = '';
      while (j < n && src[j] !== '"') {
        if (src[j] === '\\') {
          const e = src[j + 1];
          if (e === '\n') { j += 2; while (j < n && (src[j] === ' ' || src[j] === '\t')) j++; continue; }
          if (e === 'n') out += '\n'; else if (e === 't') out += '\t'; else out += e;
          j += 2;
          continue;
        }
        out += src[j];
        j++;
      }
      strings.push({ start: i, end: j + 1, text: out });
      i = j + 1;
      continue;
    }
    if (c === '\'') {
      if (d === '\\') {
        const e = src.indexOf('\'', i + 2);
        if (e > 0 && e - i <= 12) { i = e + 1; continue; }
      } else if (d !== undefined && src[i + 2] === '\'') {
        i += 3;
        continue;
      }
    }
    isCode[i] = 1;
    if (c === '(' || c === '{' || c === '[') stacks[c].push(i);
    else if (c === ')' || c === '}' || c === ']') {
      const st = stacks[pairs[c]];
      if (st.length === 0) return null;
      closeOf.set(st.pop(), i);
    }
    i++;
  }
  if (stacks['('].length || stacks['{'].length || stacks['['].length) return null;
  return { isCode, strings, closeOf };
}

/** Ranges of test-only code: every #[cfg(test)] attribute plus the item it decorates. */
function testRanges(src, A) {
  const out = [];
  for (const m of src.matchAll(/#\[cfg\(test\)\]/g)) {
    if (!A.isCode[m.index]) continue;
    let p = m.index + m[0].length;
    for (;;) {
      while (p < src.length && /\s/.test(src[p])) p++;
      if (src.startsWith('#[', p)) { const c = A.closeOf.get(p + 1); if (c === undefined) break; p = c + 1; continue; }
      if (src.startsWith('//', p)) { const e = src.indexOf('\n', p); p = e < 0 ? src.length : e; continue; }
      break;
    }
    let end = -1;
    for (let q = p; q < src.length; q++) {
      if (!A.isCode[q]) continue;
      const ch = src[q];
      if (ch === ';') { end = q + 1; break; }
      if (ch === '{') { end = A.closeOf.get(q) + 1; break; }
      if (ch === '(' || ch === '[') { q = A.closeOf.get(q); continue; }
    }
    if (end < 0) end = src.length;
    out.push([m.index, end]);
  }
  return out;
}

const inRanges = (ranges, i) => ranges.some(([a, b]) => i >= a && i < b);

const CHAR_LIT = /^'(?:\\.|[^'\\])'/;

/** Split text on a separator at bracket depth 0, ignoring quotes. `sep` is ',' or ';'. */
function splitTop(text, sep = ',') {
  const parts = [];
  let depth = 0;
  let cur = '';
  let q = null;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) { cur += ch; if (ch === q && text[i - 1] !== '\\') q = null; continue; }
    if (ch === '"') { q = ch; cur += ch; continue; }
    if (ch === '\'' && CHAR_LIT.test(text.slice(i))) { q = ch; cur += ch; continue; }
    if (ch === '(' || ch === '[' || ch === '{') depth++;
    else if (ch === ')' || ch === ']' || ch === '}') depth--;
    if (ch === sep && depth === 0) { parts.push(cur.trim()); cur = ''; continue; }
    cur += ch;
  }
  if (cur.trim()) parts.push(cur.trim());
  return parts;
}

/** Index of the bracket closing the one at text[open], quote-aware. -1 when unbalanced. */
function closeIn(text, open) {
  let depth = 0;
  let q = null;
  for (let i = open; i < text.length; i++) {
    const ch = text[i];
    if (q) { if (ch === q && text[i - 1] !== '\\') q = null; continue; }
    if (ch === '"') { q = ch; continue; }
    if (ch === '\'' && CHAR_LIT.test(text.slice(i))) { q = ch; continue; }
    if (ch === '(' || ch === '[' || ch === '{') depth++;
    else if (ch === ')' || ch === ']' || ch === '}') { depth--; if (depth === 0) return i; }
  }
  return -1;
}

const EXTRACTORS = new Set(['Json', 'Path', 'Query', 'Form', 'RawQuery', 'RawBody', 'Bytes', 'TypedHeader', 'HeaderMap', 'Multipart', 'Request']);
const RUST_KEYWORDS = new Set(['mut', 'ref', 'let', 'if', 'else', 'match', 'as', 'in', 'for', 'while', 'loop', 'return', 'true', 'false', 'self', 'Self', 'move', 'async', 'await', 'fn', 'dyn', 'impl', 'where', 'use', 'crate', 'super', 'pub', 'const', 'static', 'struct', 'enum', 'type', 'unsafe', 'break', 'continue']);
/** Methods whose ARGUMENTS are alternative values, not lookup keys. */
const ALTERNATIVE_METHODS = new Set(['unwrap_or', 'unwrap_or_else', 'unwrap_or_default', 'or', 'or_else', 'map_or', 'map_or_else', 'ok_or', 'ok_or_else', 'then_some', 'or_insert', 'or_insert_with']);
/** Log macros: their arguments are never a stored value. */
const LOG_MACROS = new Set(['info', 'warn', 'error', 'debug', 'trace', 'println', 'eprintln', 'assert', 'assert_eq', 'debug_assert']);
/** Format-style macros: the {ident} captures inside their format string are values too. */
const FORMAT_MACROS = new Set(['format', 'write', 'writeln', 'panic', 'anyhow', 'bail']);
/** Constructors: an empty container or a default is inert, its later contents speak. */
const CONSTRUCTORS = new Set(['new', 'default', 'with_capacity', 'from_iter', 'empty']);
/** Path heads that ARE an origin: the store and its configuration, the node, the clock. */
const STORE_HEADS = new Set(['db', 'sqlx']);
const CONFIG_HEADS = new Set(['pricing', 'site_config']);
const NODE_HEADS = new Set(['wrpc']);
const CLOCK_PATHS = /^(?:std::time::|chrono::)?(?:Utc|SystemTime|Instant|Local)::now$/;
const INERT_IDENTS = new Set(['None', 'Some', 'Ok', 'Err', 'Self', 'Default']);
const STATIC_STORE_TYPE = /OnceLock|LazyLock|Mutex|RwLock|HashMap|BTreeMap|'static/;

const patternIdents = (pattern) => {
  if (/^\s*Err\s*\(/.test(pattern)) return []; // an error is never a stored value
  const cleaned = pattern.replace(/\b(?:[A-Za-z_][A-Za-z0-9_]*::)*[A-Z][A-Za-z0-9_]*\s*\(/g, '(');
  return [...cleaned.matchAll(/(?<![.:A-Za-z0-9_])([a-z_][a-z0-9_]*)\b(?!\s*::)/g)].map((m) => m[1]).filter((ident) => !RUST_KEYWORDS.has(ident) && !ident.startsWith('_'));
};

function parseParams(text) {
  const out = [];
  for (const raw of splitTop(text)) {
    if (!raw) continue;
    if (/^(&\s*(mut\s+)?)?(mut\s+)?self\b/.test(raw)) { out.push({ self: true, idents: [], extractor: false, type: '', typeHead: '' }); continue; }
    let colon = -1;
    let depth = 0;
    for (let i = 0; i < raw.length; i++) {
      const ch = raw[i];
      if (ch === '(' || ch === '<' || ch === '[') depth++;
      else if (ch === ')' || ch === '>' || ch === ']') depth--;
      else if (ch === ':' && depth === 0 && raw[i + 1] !== ':' && raw[i - 1] !== ':') { colon = i; break; }
    }
    const pattern = colon < 0 ? raw : raw.slice(0, colon).trim();
    const type = colon < 0 ? '' : raw.slice(colon + 1).trim();
    const wrapper = (/^(?:[A-Za-z_][A-Za-z0-9_]*::)*([A-Z][A-Za-z0-9_]*)\s*\(/.exec(pattern) || [])[1] || '';
    const typeHead = (/^(?:&\s*(?:mut\s+)?)?(?:[A-Za-z_][A-Za-z0-9_]*::)*([A-Za-z_][A-Za-z0-9_]*)/.exec(type) || [])[1] || '';
    out.push({ self: false, pattern, type, idents: patternIdents(pattern), extractor: EXTRACTORS.has(wrapper) || EXTRACTORS.has(typeHead), typeHead });
  }
  return out;
}

/** A code slice with its comments removed (string literals kept whole). */
function codeSlice(file, from, to) {
  if (!file.stringStarts) file.stringStarts = new Map(file.A.strings.map((s) => [s.start, s.end]));
  let out = '';
  for (let i = from; i < to;) {
    const end = file.stringStarts.get(i);
    if (end !== undefined) { out += file.src.slice(i, Math.min(end, to)); i = end; continue; }
    if (file.A.isCode[i] || file.src[i] === '\'') out += file.src[i];
    i++;
  }
  return out;
}

/** Every fn declaration in a file with its signature, parameters, return type and body extent.
 * The parameter list is read with its comments removed: a comma inside a trailing comment
 *  must not become a parameter. */
function fnDecls(file) {
  const { src, A } = file;
  const re = /\b(?:pub(?:\s*\([^)]*\))?\s+)?(?:async\s+)?(?:unsafe\s+)?fn\s+([A-Za-z_][A-Za-z0-9_]*)/g;
  const out = [];
  for (const m of src.matchAll(re)) {
    if (!A.isCode[m.index]) continue;
    let p = m.index + m[0].length;
    while (p < src.length && /\s/.test(src[p])) p++;
    if (src[p] === '<') {
      let depth = 0;
      for (; p < src.length; p++) {
        if (src[p] === '<') depth++;
        else if (src[p] === '>') { depth--; if (depth === 0) { p++; break; } }
      }
    }
    while (p < src.length && /\s/.test(src[p])) p++;
    if (src[p] !== '(') continue;
    const sigEnd = A.closeOf.get(p);
    if (sigEnd === undefined) continue;
    let bodyStart = -1;
    for (let q = sigEnd + 1; q < src.length; q++) {
      if (!A.isCode[q]) continue;
      if (src[q] === '{') { bodyStart = q; break; }
      if (src[q] === ';') break;
    }
    if (bodyStart < 0) continue;
    out.push({
      ident: m[1],
      declStart: m.index,
      sigStart: p,
      sigEnd,
      isAsync: /\basync\s+fn\b/.test(m[0]),
      ret: codeSlice(file, sigEnd + 1, bodyStart).replace(/\s+/g, ' ').trim(),
      bodyStart,
      bodyEnd: A.closeOf.get(bodyStart),
      params: parseParams(codeSlice(file, p + 1, sigEnd)),
    });
  }
  return out;
}

/** The outermost fn whose extent contains offset i (an inner helper fn belongs to its host). */
function enclosingFn(file, i) {
  let best = null;
  for (const f of file.fns) {
    if (f.declStart <= i && i <= f.bodyEnd && (!best || f.declStart < best.declStart)) best = f;
  }
  return best;
}

/** Local bindings inside a fn body, each with the position it was made at: `let PAT = INIT;`,
 *  `PAT = INIT;` (assignment), `for PAT in INIT {`, `if/while let PAT = INIT {`, every
 * `match INIT { PAT =>... }` arm, and `x.insert(v)`-style container mutations (the receiver
 *  carries the argument). A tuple pattern against a tuple literal binds element by element. */
function localBindings(file, fn) {
  if (fn.locals) return fn.locals;
  const { src, A } = file;
  const map = new Map();
  const add = (pattern, init, pos, end) => {
    const p = pattern.trim();
    const v = init.trim();
    const isTuple = (t) => t.startsWith('(') && closeIn(t, 0) === t.length - 1 && splitTop(t.slice(1, -1)).length > 1;
    if (isTuple(p)) {
      const ps = splitTop(p.slice(1, -1));
      // `let (a, b) = (x, y)` binds a to x and b to y.
      if (isTuple(v)) {
        const vs = splitTop(v.slice(1, -1));
        if (ps.length === vs.length) { ps.forEach((pp, i) => add(pp, vs[i], pos, end)); return; }
      }
      // `let (a, b) = match X { P => (x, y), Q => {...; (z, w) } }` binds a to every arm's
      // first element and b to every arm's second (an arm that is a block gives its tail).
      if (/^match\b/.test(v)) {
        const open = matchOpen(v);
        const close = open < 0 ? -1 : closeIn(v, open);
        if (close > 0) {
          const tailOf = (b) => {
            if (!(b.startsWith('{') && closeIn(b, 0) === b.length - 1)) return b;
            const inner = b.slice(1, -1);
            if (/;\s*$/.test(inner)) return '';
            const stmts = splitTop(inner, ';');
            return stmts.length ? stmts[stmts.length - 1] : '';
          };
          const bodies = matchArms(v.slice(open + 1, close)).map((a) => a.body).filter((b) => !diverges(b)).map(tailOf);
          if (bodies.length && bodies.every((b) => isTuple(b) && splitTop(b.slice(1, -1)).length === ps.length)) {
            ps.forEach((pp, i) => { for (const b of bodies) add(pp, splitTop(b.slice(1, -1))[i], pos, end); });
            return;
          }
        }
      }
    }
    for (const ident of patternIdents(p)) {
      if (!map.has(ident)) map.set(ident, []);
      map.get(ident).push({ init: v, pos, end });
    }
  };
  const typeColonOf = (pattern) => {
    let d = 0;
    for (let i = 0; i < pattern.length; i++) {
      const ch = pattern[i];
      if (ch === '(' || ch === '<' || ch === '[') d++;
      else if (ch === ')' || ch === '>' || ch === ']') d--;
      else if (ch === ':' && d === 0 && pattern[i + 1] !== ':' && pattern[i - 1] !== ':') return i;
    }
    return -1;
  };
  const body = src.slice(fn.bodyStart, fn.bodyEnd + 1);
  const re = /\b(let|for|if let|while let|else if let|match)\b/g;
  for (const m of body.matchAll(re)) {
    const at = fn.bodyStart + m.index;
    if (!A.isCode[at]) continue;
    const kw = m[1];
    const p = at + m[0].length;
    if (kw === 'for' || kw === 'match') {
      let end = -1;
      let q = p;
      let inIdx = -1;
      if (kw === 'for') { inIdx = src.indexOf(' in ', p); if (inIdx < 0 || inIdx > fn.bodyEnd) continue; q = inIdx + 4; }
      for (; q <= fn.bodyEnd; q++) {
        if (!A.isCode[q]) continue;
        if (src[q] === '{') { end = q; break; }
        if (src[q] === '(' || src[q] === '[') { q = A.closeOf.get(q); continue; }
        if (src[q] === ';') break;
      }
      if (end < 0) continue;
      if (kw === 'for') { add(src.slice(p, inIdx), src.slice(inIdx + 4, end), at, end); continue; }
      const scrutinee = src.slice(p, end);
      const blockEnd = A.closeOf.get(end);
      let armStart = end + 1;
      for (let r = end + 1; r < blockEnd; r++) {
        if (!A.isCode[r]) continue;
        const ch = src[r];
        if (ch === '(' || ch === '[' || ch === '{') { r = A.closeOf.get(r); continue; }
        if (ch === '=' && src[r + 1] === '>') {
          add(src.slice(armStart, r), scrutinee, at, end);
          let s = r + 2;
          while (s < blockEnd) {
            if (!A.isCode[s]) { s++; continue; }
            const c2 = src[s];
            if (c2 === '(' || c2 === '[') { s = A.closeOf.get(s) + 1; continue; }
            if (c2 === '{') { s = A.closeOf.get(s) + 1; break; }
            if (c2 === ',') { s++; break; }
            s++;
          }
          armStart = s;
          r = s - 1;
        }
      }
      continue;
    }
    let eq = -1;
    let depth = 0;
    for (let q = p; q <= fn.bodyEnd; q++) {
      if (!A.isCode[q]) continue;
      const ch = src[q];
      if (ch === '(' || ch === '[' || ch === '{') { q = A.closeOf.get(q); continue; }
      if (ch === '<') depth++;
      else if (ch === '>' && src[q - 1] !== '-') depth--;
      else if (ch === ';') break;
      else if (ch === '=' && depth === 0 && src[q + 1] !== '=' && src[q + 1] !== '>' && src[q - 1] !== '=' && src[q - 1] !== '!' && src[q - 1] !== '<' && src[q - 1] !== '>') { eq = q; break; }
    }
    if (eq < 0) continue;
    let pattern = src.slice(p, eq);
    const tc = typeColonOf(pattern);
    if (tc >= 0) pattern = pattern.slice(0, tc);
    let end = -1;
    for (let q = eq + 1; q <= fn.bodyEnd; q++) {
      if (!A.isCode[q]) continue;
      const ch = src[q];
      if (ch === '(' || ch === '[') { q = A.closeOf.get(q); continue; }
      if (ch === '{') {
        if (kw !== 'let') { end = q; break; }
        q = A.closeOf.get(q);
        continue;
      }
      if (ch === ';' && kw === 'let') { end = q; break; }
    }
    if (end < 0) continue;
    add(pattern, src.slice(eq + 1, end), at, end);
  }
  // Plain assignments: a statement that starts with an identifier and `=` (not == / =>).
  for (const m of body.matchAll(/(?<=[;{}]\s*|\n\s*)([a-z_][a-z0-9_]*)(?:\.[a-z_][a-z0-9_]*)*\s*(=|\+=|-=)(?![=>])/g)) {
    const at = fn.bodyStart + m.index;
    if (!A.isCode[at] || RUST_KEYWORDS.has(m[1])) continue;
    let q = fn.bodyStart + m.index + m[0].length;
    let end = -1;
    for (; q <= fn.bodyEnd; q++) {
      if (!A.isCode[q]) continue;
      const ch = src[q];
      if (ch === '(' || ch === '[' || ch === '{') { q = A.closeOf.get(q); continue; }
      if (ch === ';') { end = q; break; }
    }
    if (end < 0) continue;
    add(m[1], src.slice(fn.bodyStart + m.index + m[0].length, end), at, end);
  }
  // Container mutations: whatever goes in is carried by the receiver from then on.
  for (const m of body.matchAll(/(?<![A-Za-z0-9_.])([a-z_][a-z0-9_]*)\.([a-z_][a-z0-9_]*)\s*\(/g)) {
    const at = fn.bodyStart + m.index;
    if (!A.isCode[at]) continue;
    const open = fn.bodyStart + m.index + m[0].length - 1;
    const close = A.closeOf.get(open);
    if (close === undefined) continue;
    // Map updates also reach the receiver through a chained insertion.
    const chained = /^\s*\.\s*(?:or_default|or_insert(?:_with(?:_key)?)?|and_modify)\s*\(/.test(src.slice(close + 1));
    if (!chained && !/^(?:insert|push|push_str|extend|push_back|push_front|append)$/.test(m[2])) continue;
    for (const arg of splitTop(src.slice(open + 1, close))) add(m[1], arg, at, close);
  }
  fn.locals = map;
  return map;
}

// ---- load the backend sources (test code excluded) --------------------------------------------

const mainSrc = read(MAIN_REL);
const mainA = analyzeRust(mainSrc);
if (!mainA) die(2, `CANNOT VERIFY: ${MAIN_REL} has unbalanced brackets and cannot be scanned`);
// Track inline module names too. Inside a test module an external child
// belongs under tests/ and can share its identifier with a live sibling.
const testOnlyModules = new Set();
function excludeTestModules(src, A, tests, base) {
  const nested = [];
  for (const m of src.matchAll(/\bmod\s+([a-z_0-9]+)\s*([;{])/g)) {
    if (!A.isCode[m.index]) continue;
    while (nested.length && nested.at(-1).end < m.index) nested.pop();
    if (m[2] === '{') {
      nested.push({ ident: m[1], end: A.closeOf.get(m.index + m[0].length - 1) });
    } else if (inRanges(tests, m.index)) {
      const prefix = nested.map(n => n.ident + '/').join('');
      testOnlyModules.add(base + prefix + m[1] + '.rs');
    }
  }
}
excludeTestModules(mainSrc, mainA, testRanges(mainSrc, mainA), '');

const srcDir = path.join(ROOT, BACKEND_SRC_REL);
if (!existsSync(srcDir)) die(2, `CANNOT VERIFY: scan input missing: ${BACKEND_SRC_REL}`);
const rsFiles = readdirSync(srcDir, { recursive: true })
  .map(f => f.split(path.sep).join('/')).filter(f => f.endsWith('.rs')).sort();
if (rsFiles.length === 0) die(2, `CANNOT VERIFY: zero Rust sources under ${BACKEND_SRC_REL}`);

const FILES = new Map();
for (const f of rsFiles) {
  if (testOnlyModules.has(f)) continue;
  const rel = `${BACKEND_SRC_REL}/${f}`;
  const src = read(rel);
  const A = analyzeRust(src);
  if (!A) die(2, `CANNOT VERIFY: ${rel} has unbalanced brackets and cannot be scanned`);
  const tests = testRanges(src, A);
  // The lexical sort places a sibling .rs file before its subdirectory.
  // Read child test declarations too, so nested fixture writers stay out.
  if (rel !== MAIN_REL) excludeTestModules(src, A, tests, f.replace(/(?:\/mod)?\.rs$/, '') + '/');
  const file = { rel, module: path.posix.basename(f, '.rs'), src, A, tests, fns: [], imports: new Set() };
  file.fns = fnDecls(file).filter((fn) => !inRanges(tests, fn.declStart));
  for (const fn of file.fns) fn.file = file;
  // `use crate::m::x;` and `use crate::m::{x, y};` let a bare x( in this file mean m::x(.
  for (const m of src.matchAll(/\buse\s+(?:crate|super)::([a-z_0-9]+)::(?:\{([^}]*)\}|([a-z_0-9]+))\s*;/g)) {
    if (!A.isCode[m.index] || inRanges(tests, m.index)) continue;
    for (const ident of (m[2] ? m[2].split(',') : [m[3]]).map((s) => s.trim().split(/\s+as\s+/)[0]).filter(Boolean)) file.imports.add(`${m[1]}::${ident}`);
  }
  FILES.set(rel, file);
}
const FN_INDEX = new Map(); // ident -> [fn]
for (const file of FILES.values()) for (const fn of file.fns) { if (!FN_INDEX.has(fn.ident)) FN_INDEX.set(fn.ident, []); FN_INDEX.get(fn.ident).push(fn); }

// Routed handlers: every fn ident that appears as get(x) / post(x) /... in a.route() chain.
const ROUTED = new Set();
for (const file of FILES.values()) {
  for (const m of file.src.matchAll(/\b(?:get|post|put|delete|patch|any)\(\s*(?:[a-z_0-9]+::)*([a-z_][a-z0-9_]*)\s*\)/g)) {
    if (!file.A.isCode[m.index] || inRanges(file.tests, m.index)) continue;
    if (FN_INDEX.has(m[1])) ROUTED.add(m[1]);
  }
}
if (ROUTED.size === 0) die(2, 'CANNOT VERIFY: zero routed handlers scanned, so reachability cannot be graded');

// ---- scan 1: the schema, from migrations and startup DDL ---------------------------------------------------

const migDir = path.join(ROOT, MIGRATIONS_REL);
if (!existsSync(migDir)) die(2, `CANNOT VERIFY: scan input missing: ${MIGRATIONS_REL}`);
const migrations = readdirSync(migDir).filter((f) => /^\d+_.*\.sql$/.test(f)).sort();
// These additive changes must remain readable by the previous binary.
// Scan them after ordinary SQLx migrations, in backend startup order.
migrations.push(...readdirSync(path.join(migDir, 'rolling'))
  .filter((f) => /\.sql$/.test(f)).sort().map((f) => `rolling/${f}`));
if (migrations.length === 0) die(2, `CANNOT VERIFY: zero migrations under ${MIGRATIONS_REL}`);

const TABLES = new Map(); // table -> { declared_in, columns: Map }
const migrationWrites = []; // { table, column, migration, expr }
const CONSTRAINT_LINE = /^(PRIMARY KEY|UNIQUE|CONSTRAINT|FOREIGN KEY|CHECK)\b/i;

function parseColumnLine(line) {
  const m = /^([a-z_][a-z0-9_]*)\s+(.*)$/i.exec(line);
  if (!m) return null;
  let rest = m[2].replace(/,\s*$/, '').trim();
  const flags = { primary_key: /\bPRIMARY KEY\b/i.test(rest), unique: /\bUNIQUE\b/i.test(rest), identity: /GENERATED ALWAYS AS IDENTITY/i.test(rest) };
  let dflt = null;
  const dm = /\bDEFAULT\s+(.+)$/i.exec(rest);
  if (dm) { dflt = dm[1].trim(); rest = rest.slice(0, dm.index).trim(); }
  const typeM = /^(.*?)(?:\s+(?:NOT NULL|NULL|PRIMARY KEY|UNIQUE|GENERATED|REFERENCES)\b.*)?$/i.exec(rest);
  const sqlType = (typeM ? typeM[1] : rest).trim();
  const notNull = /\bNOT NULL\b/i.test(m[2]) || flags.primary_key;
  return { column: m[1].toLowerCase(), sql_type: sqlType, not_null: notNull, default_sql: dflt, ...flags };
}

/** Split an ALTER TABLE tail on commas that separate top-level actions. SQL strings,
 *  quoted identifiers, dollar-quoted bodies, comments and parenthesized expressions may
 *  contain commas without starting another action. Returns null when the tail is unbalanced,
 *  because accepting a partial definition would make a column disappear from the inventory. */
function splitSqlAlterActions(text) {
  const out = [];
  let start = 0;
  let depth = 0;
  let quote = null;
  let dollar = null;
  let blockComment = 0;
  let lineComment = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const next = text[i + 1];
    if (lineComment) {
      if (ch === '\n') lineComment = false;
      continue;
    }
    if (blockComment > 0) {
      if (ch === '/' && next === '*') { blockComment++; i++; }
      else if (ch === '*' && next === '/') { blockComment--; i++; }
      continue;
    }
    if (dollar) {
      if (text.startsWith(dollar, i)) { i += dollar.length - 1; dollar = null; }
      continue;
    }
    if (quote) {
      if (ch === quote) {
        if (next === quote) i++;
        else quote = null;
      }
      continue;
    }
    if (ch === '-' && next === '-') { lineComment = true; i++; continue; }
    if (ch === '/' && next === '*') { blockComment = 1; i++; continue; }
    if (ch === "'" || ch === '"') { quote = ch; continue; }
    if (ch === '$') {
      const tag = /^\$[A-Za-z_][A-Za-z0-9_]*\$|^\$\$/.exec(text.slice(i));
      if (tag) { dollar = tag[0]; i += dollar.length - 1; continue; }
    }
    if (ch === '(' || ch === '[') depth++;
    else if (ch === ')' || ch === ']') {
      depth--;
      if (depth < 0) return null;
    } else if (ch === ',' && depth === 0) {
      out.push(text.slice(start, i).trim());
      start = i + 1;
    }
  }
  if (quote || dollar || blockComment > 0 || depth !== 0) return null;
  out.push(text.slice(start).trim());
  return out;
}

/** Remove SQL comments without changing quoted values or offsets. */
function stripSqlComments(text) {
  const out = text.split('');
  let quote = null;
  let dollar = null;
  let blockComment = 0;
  let lineComment = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const next = text[i + 1];
    if (lineComment) {
      if (ch === '\n') lineComment = false;
      else out[i] = ' ';
      continue;
    }
    if (blockComment > 0) {
      out[i] = ch === '\n' ? '\n' : ' ';
      if (ch === '/' && next === '*') { out[i + 1] = ' '; blockComment++; i++; }
      else if (ch === '*' && next === '/') { out[i + 1] = ' '; blockComment--; i++; }
      continue;
    }
    if (dollar) {
      if (text.startsWith(dollar, i)) { i += dollar.length - 1; dollar = null; }
      continue;
    }
    if (quote) {
      if (ch === quote) {
        if (next === quote) i++;
        else quote = null;
      }
      continue;
    }
    if (ch === '-' && next === '-') { out[i] = out[i + 1] = ' '; lineComment = true; i++; continue; }
    if (ch === '/' && next === '*') { out[i] = out[i + 1] = ' '; blockComment = 1; i++; continue; }
    if (ch === "'" || ch === '"') { quote = ch; continue; }
    if (ch === '$') {
      const tag = /^\$[A-Za-z_][A-Za-z0-9_]*\$|^\$\$/.exec(text.slice(i));
      if (tag) { dollar = tag[0]; i += dollar.length - 1; }
    }
  }
  return quote || dollar || blockComment > 0 ? null : out.join('');
}

/** A same-length view with comments and quoted strings blanked. Dollar-quoted procedural bodies
 *  stay visible because migrations can execute schema DDL inside them. */
function sqlCodeView(text) {
  const out = text.split('');
  let quote = null;
  let blockComment = 0;
  let lineComment = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const next = text[i + 1];
    if (lineComment) {
      if (ch === '\n') lineComment = false;
      else out[i] = ' ';
      continue;
    }
    if (blockComment > 0) {
      out[i] = ch === '\n' ? '\n' : ' ';
      if (ch === '/' && next === '*') { out[i + 1] = ' '; blockComment++; i++; }
      else if (ch === '*' && next === '/') { out[i + 1] = ' '; blockComment--; i++; }
      continue;
    }
    if (quote) {
      out[i] = ch === '\n' ? '\n' : ' ';
      if (ch === quote) {
        if (next === quote) { out[i + 1] = ' '; i++; }
        else quote = null;
      }
      continue;
    }
    if (ch === '-' && next === '-') { out[i] = out[i + 1] = ' '; lineComment = true; i++; continue; }
    if (ch === '/' && next === '*') { out[i] = out[i + 1] = ' '; blockComment = 1; i++; continue; }
    if (ch === "'" || ch === '"') { out[i] = ' '; quote = ch; }
  }
  return quote || blockComment > 0 ? null : out.join('');
}

/** Find the semicolon ending one schema statement. The scan starts at the DDL keyword, so an
 *  ALTER nested inside a dollar-quoted DO body still ends at its own semicolon. */
function sqlStatementEnd(text, from) {
  let quote = null;
  let dollar = null;
  let blockComment = 0;
  let lineComment = false;
  for (let i = from; i < text.length; i++) {
    const ch = text[i];
    const next = text[i + 1];
    if (lineComment) { if (ch === '\n') lineComment = false; continue; }
    if (blockComment > 0) {
      if (ch === '/' && next === '*') { blockComment++; i++; }
      else if (ch === '*' && next === '/') { blockComment--; i++; }
      continue;
    }
    if (dollar) {
      if (text.startsWith(dollar, i)) { i += dollar.length - 1; dollar = null; }
      continue;
    }
    if (quote) {
      if (ch === quote) {
        if (next === quote) i++;
        else quote = null;
      }
      continue;
    }
    if (ch === '-' && next === '-') { lineComment = true; i++; continue; }
    if (ch === '/' && next === '*') { blockComment = 1; i++; continue; }
    if (ch === "'" || ch === '"') { quote = ch; continue; }
    if (ch === '$') {
      const tag = /^\$[A-Za-z_][A-Za-z0-9_]*\$|^\$\$/.exec(text.slice(i));
      if (tag) { dollar = tag[0]; i += dollar.length - 1; continue; }
    }
    if (ch === ';') return i;
  }
  return -1;
}

const droppedTables = new Set();
// A validation changes no columns. Only accept it for a CHECK already
// encountered on this table, in the order migrations actually declare it.
const tableChecks = new Map();

function scanSchemaSources() {
  for (const mig of migrations) {
    const rel = `${MIGRATIONS_REL}/${mig}`;
    scanSchema(rel, read(rel));
  }
  if (!TABLES.size) die(2, `CANNOT VERIFY: zero CREATE TABLE statements scanned from ${MIGRATIONS_REL}`);
  // Production creates several tables directly at startup. Feed the literal
  // SQL through the same parser. A final sqlx statement may omit the ';'.
  for (const file of FILES.values()) for (const lit of file.A.strings) {
    if (inRanges(file.tests, lit.start)) continue;
    // Include unsupported relation modifiers too, so the shared parser can reject them.
    if (!/\b(?:CREATE(?:\s+(?:GLOBAL|LOCAL|TEMP(?:ORARY)?|UNLOGGED|FOREIGN))*|ALTER|DROP)\s+TABLE\b/i.test(lit.text)) continue;
    const sql = lit.text.trimEnd();
    scanSchema(file.rel, sql.endsWith(';') ? sql : sql + ';');
  }
}

function scanSchema(rel, raw) {
  const ddl = sqlCodeView(raw);
  if (ddl === null) die(1, `INVENTORY RED: ${rel} has an unclosed SQL string or block comment, so schema DDL cannot be counted`);
  if (/\bEXECUTE\b/i.test(ddl)) die(1, `INVENTORY RED: ${rel} uses dynamic SQL EXECUTE; generated schema text cannot be inventoried statically`);
  if (/\bCREATE\s+(?:(?:GLOBAL|LOCAL)\s+)?(?:TEMP(?:ORARY)?|UNLOGGED|FOREIGN)\s+TABLE\b/i.test(ddl)) {
    die(1, `INVENTORY RED: ${rel} uses an unsupported CREATE TABLE relation form; only an ordinary persistent table is modelled`);
  }
  let createCount = 0;
  for (const m of raw.matchAll(/CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:app\.)?([a-z_][a-z0-9_]*)\s*\(([\s\S]*?)\n\);/gi)) {
    createCount++;
    const table = m[1].toLowerCase();
    if (!TABLES.has(table)) TABLES.set(table, { declared_in: rel, columns: new Map() });
    const t = TABLES.get(table);
    const cleanBody = stripSqlComments(m[2]);
    if (cleanBody === null) die(1, `INVENTORY RED: ${rel} has an unclosed quote or comment in CREATE TABLE ${table}`);
    const items = splitSqlAlterActions(cleanBody);
    if (!items || items.length === 0) die(1, `INVENTORY RED: ${rel} has an unreadable CREATE TABLE body in ${table}`);
    const itemColumns = [];
    for (const item of items) {
      const line = item.replace(/\s+/g, ' ').trim();
      if (!line || CONSTRAINT_LINE.test(line)) continue;
      const col = parseColumnLine(line);
      if (!col) die(1, `INVENTORY RED: ${rel} declares a CREATE TABLE item in ${table} this generator cannot parse: ${line}`);
      itemColumns.push(col);
    }
    const lineColumns = [];
    const inlineComments = new Map();
    for (const rawLine of m[2].split('\n')) {
      const commentIdx = rawLine.indexOf('--');
      const comment = commentIdx >= 0 ? rawLine.slice(commentIdx + 2).trim() : null;
      const line = (commentIdx >= 0 ? rawLine.slice(0, commentIdx) : rawLine).trim();
      if (!line || CONSTRAINT_LINE.test(line)) continue;
      const col = parseColumnLine(line);
      // A column line the parser cannot read would vanish from the inventory silently; refuse.
      if (!col) die(1, `INVENTORY RED: ${rel} declares a column line in ${table} this generator cannot parse: ${line}`);
      lineColumns.push(col.column);
      if (comment) inlineComments.set(col.column, comment);
    }
    if (itemColumns.length !== lineColumns.length || itemColumns.some((col, i) => col.column !== lineColumns[i])) {
      die(1, `INVENTORY RED: ${rel} puts multiple CREATE TABLE column items on one line in ${table}; use one column per line so none can collapse into another column's SQL type`);
    }
    for (const col of itemColumns) {
      if (!t.columns.has(col.column)) t.columns.set(col.column, { ...col, sql_comment: inlineComments.get(col.column) || null, declared_in: rel });
    }
  }
  let alterCount = 0;
  for (const m of ddl.matchAll(/\bALTER\s+TABLE\b/gi)) {
    const end = sqlStatementEnd(raw, m.index);
    if (end < 0) die(1, `INVENTORY RED: ${rel} carries an ALTER TABLE without a readable terminating semicolon`);
    const statement = raw.slice(m.index, end + 1);
    const head = /^ALTER\s+TABLE\s+(?:app\.)?([a-z_][a-z0-9_]*)\s+([\s\S]*);$/i.exec(statement);
    if (!head) die(1, `INVENTORY RED: ${rel} carries an unmodelled ALTER TABLE header`);
    const table = head[1].toLowerCase();
    if (!TABLES.has(table)) die(1, `INVENTORY RED: ${rel} alters a table the schema never created (${table})`);
    const cleanTail = stripSqlComments(head[2]);
    if (cleanTail === null) die(1, `INVENTORY RED: ${rel} has an unclosed quote or comment in ALTER TABLE`);
    const actions = splitSqlAlterActions(cleanTail);
    if (!actions || actions.length !== 1) die(1, `INVENTORY RED: ${rel} carries a multi-action ALTER TABLE; only one action per statement is modelled, so every added column is inventoried`);
    const action = actions[0].replace(/\s+/g, ' ').trim();
    const add = /^ADD\s+(?:COLUMN\s+)?(?:IF\s+NOT\s+EXISTS\s+)?(?!CONSTRAINT\b|CHECK\b|UNIQUE\b|PRIMARY\b|FOREIGN\b|EXCLUDE\b)([a-z_][a-z0-9_]*)\s+([\s\S]+)$/i.exec(action);
    if (add) {
      const col = parseColumnLine(`${add[1]} ${add[2]}`);
      if (!col) die(1, `INVENTORY RED: ${rel} carries an ADD column action this generator cannot parse`);
      if (!TABLES.get(table).columns.has(col.column)) TABLES.get(table).columns.set(col.column, { ...col, sql_comment: null, declared_in: rel });
    } else if (/^DROP\s+CONSTRAINT\s+IF\s+EXISTS\s+[a-z_][a-z0-9_]*$/i.test(action)) {
      tableChecks.get(table)?.delete(action.split(' ').at(-1).toLowerCase());
    } else if (/^ALTER\s+COLUMN\s+[a-z_][a-z0-9_]*\s+SET\s+DEFAULT\s+.+$/i.test(action)) {
      const sd = /^ALTER\s+COLUMN\s+([a-z_][a-z0-9_]*)\s+SET\s+DEFAULT\s+(.+)$/i.exec(action);
      const col = TABLES.get(table).columns.get(sd[1].toLowerCase());
      if (!col) die(1, `INVENTORY RED: ${rel} sets a default on ${table}.${sd[1]}, which is not a column`);
      col.default_sql = sd[2].trim();
    } else {
      const check = /^ADD CONSTRAINT ([a-z_][a-z0-9_]*) CHECK\s*\((.+)\)(?: NOT VALID)?$/i.exec(action);
      const validation = /^VALIDATE CONSTRAINT ([a-z_][a-z0-9_]*)$/i.exec(action);
      if (check && check[2].trim()) {
        const checkName = check[1].toLowerCase();
        if (!tableChecks.has(table)) tableChecks.set(table, new Set());
        if (tableChecks.get(table).has(checkName)) die(1, `INVENTORY RED: ${rel} adds duplicate CHECK ${table}.${checkName}`);
        tableChecks.get(table).add(checkName);
      } else if (validation) {
        const checkName = validation[1].toLowerCase();
        if (!tableChecks.get(table)?.has(checkName)) die(1, `INVENTORY RED: ${rel} validates unknown CHECK ${table}.${checkName}`);
      } else {
        die(1, `INVENTORY RED: ${rel} carries an unmodelled ALTER TABLE action; only one column addition, one named CHECK, one named validation, one DROP CONSTRAINT IF EXISTS, or one ALTER COLUMN SET DEFAULT is consumed`);
      }
    }
    alterCount++;
  }
  const allCreates = (ddl.match(/\bCREATE\s+TABLE\b/gi) || []).length;
  const allAlters = (ddl.match(/\bALTER\s+TABLE\b/gi) || []).length;
  if (allCreates !== createCount) die(1, `INVENTORY RED: ${rel} has ${allCreates} CREATE TABLE statement(s) but only ${createCount} in the modelled shape`);
  if (allAlters !== alterCount) die(1, `INVENTORY RED: ${rel} has ${allAlters} ALTER TABLE statement(s) but only ${alterCount} in the modelled shapes`);
  // DROP TABLE, modelled in exactly ONE spelling: DROP TABLE IF EXISTS app.<t>;
  // Until this was added the parser read CREATE and ALTER and silently ignored DROP, so a
  // retired table stayed in the inventory for ever: the file claimed a surface the schema
  // no longer has. Every other DROP spelling (a bare DROP TABLE, a CASCADE that could take
  // dependants with it, DROP SCHEMA) is REFUSED rather than half-modelled, the same discipline
  // scripts/generate-exposure-budget.mjs already applies to the same statements.
  const allDrops = (ddl.match(/\bDROP\s+TABLE\b/gi) || []).length;
  const modelledDrops = [...raw.matchAll(/DROP\s+TABLE\s+IF\s+EXISTS\s+app\.([a-z_][a-z0-9_]*)\s*;/gi)];
  if (allDrops !== modelledDrops.length) {
    die(1, `INVENTORY RED: ${rel} has ${allDrops} DROP TABLE statement(s) but only ${modelledDrops.length} in the modelled shape (DROP TABLE IF EXISTS app.<t>;). Extend this generator before landing that migration.`);
  }
  if (/\bDROP\s+SCHEMA\b/i.test(ddl)) {
    die(1, `INVENTORY RED: ${rel} carries a DROP SCHEMA this generator does not model.`);
  }
  for (const d of modelledDrops) {
    const table = d[1].toLowerCase();
    if (!TABLES.has(table)) die(1, `INVENTORY RED: ${rel} drops a table the schema never created (${table})`);
    TABLES.delete(table);
    tableChecks.delete(table);
    droppedTables.add(table);
  }

  // A data-fixing UPDATE inside a migration writes a column too (a service decision, applied once).
  let updateCount = 0;
  for (const m of ddl.matchAll(/\bUPDATE\b/gi)) {
    const end = sqlStatementEnd(raw, m.index);
    if (end < 0) die(1, `INVENTORY RED: ${rel} carries an UPDATE without a readable terminating semicolon`);
    const statement = stripSqlComments(raw.slice(m.index, end + 1));
    if (statement === null) die(1, `INVENTORY RED: ${rel} has an unclosed quote or comment in UPDATE`);
    const parsed = /^UPDATE\s+(?:app\.)?([a-z_][a-z0-9_]*)(?:\s+(?:AS\s+)?(?!SET\b)[a-z_][a-z0-9_]*)?\s+SET\s+([\s\S]*?)\s+WHERE\s+[\s\S]+;$/i.exec(statement);
    if (!parsed) {
      if (!/\bWHERE\b/i.test(statement)) die(1, `INVENTORY RED: ${rel} carries an UPDATE without WHERE; an unbounded migration write is not modelled`);
      die(1, `INVENTORY RED: ${rel} carries an unmodelled UPDATE shape`);
    }
    const assignments = splitSqlAlterActions(parsed[2]);
    if (!assignments || assignments.length === 0) die(1, `INVENTORY RED: ${rel} carries an UPDATE with no readable assignments`);
    for (const part of assignments) {
      const assignment = /^([a-z_][a-z0-9_]*)\s*=\s*([\s\S]+)$/i.exec(part.trim());
      if (!assignment) die(1, `INVENTORY RED: ${rel} carries an unreadable UPDATE assignment`);
      migrationWrites.push({ table: parsed[1].toLowerCase(), column: assignment[1].toLowerCase(), migration: rel, expr: assignment[2].trim() });
    }
    updateCount++;
  }
  const allUpdates = (ddl.match(/\bUPDATE\b/gi) || []).length;
  if (allUpdates !== updateCount) die(1, `INVENTORY RED: ${rel} has ${allUpdates} UPDATE statement(s) but only ${updateCount} in the modelled shape`);
}
scanSchemaSources();
// A write recorded against a table a later migration retired is not a live write.
for (let i = migrationWrites.length - 1; i >= 0; i--) {
  if (droppedTables.has(migrationWrites[i].table)) migrationWrites.splice(i, 1);
}
if (TABLES.size === 0) die(2, `CANNOT VERIFY: zero CREATE TABLE statements scanned from ${MIGRATIONS_REL}`);
const columnCount = [...TABLES.values()].reduce((n, t) => n + t.columns.size, 0);
if (columnCount === 0) die(2, `CANNOT VERIFY: zero columns scanned from ${MIGRATIONS_REL}`);

// ---- scan 2: the attestors (modules that read a *_BASE variable) ------------------------------

const ATTESTORS = [];
for (const file of FILES.values()) {
  // Any spelling of the read: std::env::var("X"), env::var("X"), or a bare var("X") after a use.
  for (const m of file.src.matchAll(/(?<![A-Za-z0-9_])(?:std::)?(?:env::)?var\("([A-Z][A-Z0-9_]*_BASE)"\)/g)) {
    if (inRanges(file.tests, m.index)) continue;
    const after = file.src.slice(m.index, m.index + 600);
    const constDefault = /const\s+[A-Z_]*BASE[A-Z_]*\s*:\s*&str\s*=\s*"([^"]+)"/.exec(file.src);
    const inlineDefault = /"(https?:\/\/[^"]+)"/.exec(after);
    const timeout = /const\s+[A-Z_]*TIMEOUT[A-Z_]*\s*:\s*Duration\s*=\s*Duration::from_secs\((\d+)\)/.exec(file.src);
    const ttl = /const\s+[A-Z_]*TTL[A-Z_]*\s*:\s*Duration\s*=\s*Duration::from_secs\((\d+)\)/.exec(file.src);
    const networkFns = file.fns.filter((fn) => fn.isAsync).map((fn) => fn.ident).sort();
    const structs = [];
    for (const s of file.src.matchAll(/\bstruct\s+([A-Za-z_][A-Za-z0-9_]*)\s*\{([^}]*)\}/g)) {
      if (inRanges(file.tests, s.index) || !file.A.isCode[s.index]) continue;
      const fields = [];
      for (const line of s[2].split('\n')) {
        const fm = /^\s*(?:pub(?:\([^)]*\))?\s+)?([a-z_][a-z0-9_]*)\s*:\s*([^,]+),?\s*$/.exec(line.replace(/\/\/.*$/, ''));
        if (fm) fields.push({ field: fm[1], rust_type: fm[2].trim() });
      }
      structs.push({ struct_name: s[1], fields });
    }
    ATTESTORS.push({
      module: file.rel,
      env_var: m[1],
      default_base: constDefault ? constDefault[1] : inlineDefault ? inlineDefault[1] : null,
      timeout_secs: timeout ? parseInt(timeout[1], 10) : null,
      cache_ttl_secs: ttl ? parseInt(ttl[1], 10) : null,
      uses_http_client: /\breqwest\b/.test(file.src),
      network_fns: networkFns,
      structs,
    });
  }
}
ATTESTORS.sort((a, b) => cmpStr(a.module, b.module) || cmpStr(a.env_var, b.env_var));
if (ATTESTORS.length === 0) die(2, 'CANNOT VERIFY: zero *_BASE environment reads scanned, so no attestor can be classified');
const nameResolvers = ATTESTORS.filter((a) => a.env_var === NAME_RESOLVER_ENV);
if (nameResolvers.length !== 1) die(1, `INVENTORY RED: ${NAME_RESOLVER_ENV} is read by ${nameResolvers.length} module(s); exactly one ident resolver is allowed`);
const NAME_RESOLVER = nameResolvers[0];
const ATTESTOR_MODULES = new Set(ATTESTORS.map((a) => path.basename(a.module, '.rs')));
// A call to any attestor's async fn is a wire-attested value wherever it appears.
const ATTESTOR_NETWORK_FNS = new Map();
for (const a of ATTESTORS) for (const fnName of a.network_fns) ATTESTOR_NETWORK_FNS.set(fnName, a.module);
// A fn that returns the rpc client hands out the node's voice; calls into it are chain sources.
const isRpcType = (t) => /\bRpc[A-Za-z]*\b|Client\b|\bwrpc\b/.test(t) && !/\breqwest\b/.test(t);
const isInfraType = (t) => /\bDb\b|Pool\b|Executor\b|Transaction\b|Extension\b|\bE\b/.test(t) && !isRpcType(t);
const RPC_RETURNING = new Set();
for (const file of FILES.values()) for (const fn of file.fns) if (isRpcType(fn.ret) && !/\breqwest\b/.test(file.src.slice(fn.declStart, fn.bodyStart))) RPC_RETURNING.add(fn.ident);
// A zero-parameter fn that hands out a static container is a store shared between handlers:
// its contents are whatever any live fn inserted into it.
const STATIC_STORES = new Set();
for (const file of FILES.values()) for (const fn of file.fns) if (fn.params.length === 0 && STATIC_STORE_TYPE.test(fn.ret)) STATIC_STORES.add(fn.ident);

// ---- scan 3: SQL writers (backend literals, migrations, operator scripts) ----------------------

function parseSetList(s) {
  const upper = s.toUpperCase();
  let cut = -1;
  let depth = 0;
  let q = null;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (q) { if (ch === q) q = null; continue; }
    if (ch === '\'') { q = ch; continue; }
    if (ch === '(') depth++;
    else if (ch === ')') depth--;
    else if (depth === 0 && (upper.startsWith(' WHERE ', i) || upper.startsWith(' RETURNING ', i) || upper.startsWith(' FROM ', i))) { cut = i; break; }
  }
  const body = cut < 0 ? s : s.slice(0, cut);
  return splitTop(body).map((part) => {
    const eq = part.indexOf('=');
    if (eq < 0) return null;
    const column = part.slice(0, eq).trim().replace(/^[a-z_]+\./, '');
    // A column whose NAME is interpolated at runtime cannot be inventoried: say so, never skip.
    if (/\$9\d{3}/.test(column)) return { column, expr: part.slice(eq + 1).trim(), dynamicColumn: true };
    return { column, expr: part.slice(eq + 1).trim() };
  }).filter((a) => a && (a.dynamicColumn || /^[a-z_][a-z0-9_]*$/.test(a.column)));
}

function parseSqlWrite(text) {
  const sql = text.replace(/\s+/g, ' ').trim();
  let m = /^INSERT INTO (?:app\.)?([a-z_][a-z0-9_]*)(?:\s+AS\s+[a-z_][a-z0-9_]*)?\s*\(([^)]*)\)\s*(VALUES\s*\()?/i.exec(sql);
  if (m) {
    const table = m[1];
    const cols = splitTop(m[2]);
    const assignments = [];
    let rest;
    if (m[3]) {
      const vStart = m[0].length - 1;
      // SQL literals can contain commas or parentheses. Rust character
      // handling would also read the comma between adjacent strings as
      // a quoted character and lose all later positional binds.
      const view = sqlCodeView(sql);
      const vEnd = view === null ? -1 : closeIn(view, vStart);
      if (vEnd < 0) die(1, 'INVENTORY RED: malformed INSERT values on ' + table);
      const vals = splitSqlAlterActions(sql.slice(vStart + 1, vEnd));
      if (!vals || vals.some(v => !v)) die(1, 'INVENTORY RED: empty INSERT expression on ' + table);
      if (vals.length !== cols.length) return { table, statement: 'insert', assignments: [], arityMismatch: true };
      cols.forEach((c, i) => assignments.push({ column: c, expr: vals[i] }));
      rest = sql.slice(vEnd + 1);
    } else {
      rest = sql.slice(m[0].length);
      const select = /^SELECT (\$\d+(?:\s*,\s*\$\d+)*) WHERE NOT EXISTS \(/i.exec(rest);
      if (select) {
        const vals = splitTop(select[1]);
        if (vals.length !== cols.length) return { table, statement: 'insert', assignments: [], arityMismatch: true };
        cols.forEach((c, i) => assignments.push({ column: c, expr: vals[i] }));
      } else {
        cols.forEach((c) => assignments.push({ column: c, expr: 'SELECT ...' }));
      }
    }
    const oc = /ON CONFLICT\s*(?:\([^)]*\)|ON CONSTRAINT \w+)?\s*DO UPDATE SET\s+/i.exec(rest);
    if (oc) {
      const inserted = new Map(assignments.map(a => [a.column.toLowerCase(), a.expr]));
      for (const a of parseSetList(rest.slice(oc.index + oc[0].length))) {
        // EXCLUDED carries the proposed insert value. Its use on a different
        // column or alongside another bind is a separate provenance path.
        const view = sqlCodeView(a.expr);
        if (view === null) die(1, 'INVENTORY RED: malformed conflict assignment on ' + table);
        const refs = [...view.matchAll(/\bexcluded\s*\.\s*(\w+)/gi)];
        const target = a.column.toLowerCase();
        if (refs.length && inserted.has(target) && refs.every(r => r[1].toLowerCase() === target) && !/\$\d+/.test(view)) continue;
        for (const r of refs.reverse()) {
          const ref = r[1].toLowerCase();
          if (TABLES.has(table) && !TABLES.get(table).columns.has(ref)) {
            die(1, 'INVENTORY RED: conflict uses ' + table + '.' + ref + ', which the schema does not declare');
          }
          const value = inserted.get(ref);
          if (value !== undefined) a.expr = a.expr.slice(0, r.index) + value + a.expr.slice(r.index + r[0].length);
        }
        assignments.push(a);
      }
    }
    return { table, statement: 'insert', assignments };
  }
  m = /^UPDATE (?:app\.)?([a-z_][a-z0-9_]*)(?:\s+(?:AS\s+)?[a-z_][a-z0-9_]*)?\s+SET\s+/i.exec(sql);
  if (m) {
    const tail = sql.slice(m[0].length);
    const assignments = parseSetList(tail);
    // Bulk updates can assign columns from an aliased row in UNNEST.
    // Resolve each alias back to the positional bind which supplied it.
    if (/\bFROM unnest\s*\(/i.test(tail)) {
      const row = /\bFROM unnest\s*\(([^()]+)\) AS (\w+)\(([^()]+)\)/i.exec(tail);
      if (!row) die(1, 'INVENTORY RED: unsupported UNNEST expression on ' + m[1]);
      const args = splitTop(row[1]);
      const aliases = splitTop(row[3]);
      if (args.length !== aliases.length || new Set(aliases).size !== aliases.length) {
        die(1, 'INVENTORY RED: ambiguous UNNEST columns on ' + m[1]);
      }
      for (const part of assignments) {
        if (!part.expr.startsWith(row[2] + '.')) continue;
        const pos = aliases.indexOf(part.expr.slice(row[2].length + 1));
        if (pos < 0 || !/^\$\d+(?:::\w+\[\])?$/.test(args[pos])) die(1, 'INVENTORY RED: unknown UNNEST bind on ' + m[1]);
        part.expr = args[pos].split('::')[0];
      }
    }
    return { table: m[1], statement: 'update', assignments };
  }
  return null;
}

/** The `.bind(...)` chain that follows a query literal, in order, each with its position. */
function bindChain(file, litEnd) {
  const { src, A } = file;
  let p = litEnd;
  for (; p < src.length; p++) if (A.isCode[p] && src[p] === ')') break;
  p++;
  const binds = [];
  for (;;) {
    while (p < src.length && (/\s/.test(src[p]) || !A.isCode[p])) p++;
    if (!src.startsWith('.bind(', p)) break;
    const open = p + 5;
    const close = A.closeOf.get(open);
    if (close === undefined) break;
    binds.push({ text: codeSlice(file, open + 1, close).trim(), pos: open });
    p = close + 1;
  }
  return binds;
}

/** SQL assembled with format!: every `{}` / `{ident}` placeholder becomes a synthetic bind
 * ($9001, $9002,...) whose value is the matching format! argument or captured identifier, so
 *  an interpolated value is traced like a bound one. A placeholder in the table or column
   * position is a dynamic identifier, which no inventory can honestly carry: exit 1. */
const FMT_BASE = 9000;
function formatArgsFor(file, lit) {
  const before = codeSlice(file, Math.max(0, lit.start - 40), lit.start);
  if (!/format!\s*\(\s*$/.test(before)) return null;
  const open = file.src.lastIndexOf('(', lit.start);
  const close = file.A.closeOf.get(open);
  if (close === undefined) return null;
  const args = splitTop(codeSlice(file, open + 1, close)).slice(1);
  return { args, pos: open };
}

const WRITERS = [];
function addWriter(file, fn, lit, litEndForBinds) {
  let sqlText = lit.text;
  const fmtBinds = [];
  if (/\{[a-z_]*(?::[^}]*)?\}/.test(sqlText)) {
    const fmt = formatArgsFor(file, lit);
    if (!fmt) return; // not a format! string: braces here are not placeholders
    let k = 0;
    let positional = 0;
    sqlText = sqlText.replace(/\{\{|\}\}|\{([a-z_][a-z0-9_]*)?(?::[^}]*)?\}/g, (m, ident) => {
      if (m === '{{' || m === '}}') return m;
      k++;
      const text = ident !== undefined ? ident : fmt.args[positional++];
      fmtBinds[FMT_BASE + k - 1] = text === undefined ? null : { text, pos: fmt.pos };
      return `$${FMT_BASE + k}`;
    });
    const head = sqlText.slice(0, Math.max(0, sqlText.search(/\bVALUES\b|\bSET\b/i)));
    if (/\$9\d{3}/.test(head)) die(1, `INVENTORY RED: ${file.rel}::${fn.ident} builds a SQL writer whose table or column list is interpolated at runtime; a column this generator cannot identify cannot be inventoried`);
  }
  const parsed = parseSqlWrite(sqlText);
  if (!parsed) return;
  if (parsed.assignments.some((a) => a.dynamicColumn)) die(1, `INVENTORY RED: ${file.rel}::${fn.ident} writes ${parsed.table} through a column identifier interpolated at runtime; a column this generator cannot identify cannot be inventoried`);
  const binds = bindChain(file, litEndForBinds);
  const bindAt = (i) => (i > FMT_BASE ? fmtBinds[i - 1] ?? null : binds[i - 1] ?? null);
  const assignments = parsed.assignments.map(({ column, expr }) => {
    const single = /^'?\$(\d+)(?:::[a-z]+)?'?$/i.exec(expr);
    const refs = [...expr.matchAll(/\$(\d+)/g)].map((x) => parseInt(x[1], 10));
    if (single) return { column, value: { sourceType: 'bind', index: parseInt(single[1], 10), bind: bindAt(parseInt(single[1], 10)), expr } };
    if (refs.length) return { column, value: { sourceType: 'bind-derived', indices: refs, binds: refs.map(bindAt), expr } };
    return { column, value: { sourceType: 'literal-sql', expr } };
  });
  WRITERS.push({ file, fn, table: parsed.table, statement: parsed.statement, assignments, arityMismatch: !!parsed.arityMismatch });
}
function modulePrefix(file) {
  const part = file.rel.slice(BACKEND_SRC_REL.length + 1, -3).replace(/\/mod$/, '');
  return /^(main|lib)$/.test(part) ? '' : part.replaceAll('/', '::') + '::';
}

function refersTo(file, other, prefix, ident) {
  if (!prefix) return file === other || other.imports.has(file.module + '::' + ident);
  let base = '';
  if (prefix.startsWith('crate::')) prefix = prefix.slice(7);
  else {
    base = modulePrefix(other);
    prefix = prefix.replace(/^self::/, '');
    while (prefix.startsWith('super::')) {
      base = base.replace(/\w+::$/, '');
      prefix = prefix.slice(7);
    }
  }
  return base + prefix === modulePrefix(file);
}

/** A query may receive a named SQL literal. Locate binds after the query
 * call itself, even with nested generic return types and trailing commas. */
function addNamedUses(file, fn, lit, ident) {
  const useRe = new RegExp('\\bquery(?:_as|_scalar)?(?:\\s*::\\s*<[^;{}]*?>)?\\s*\\(\\s*&?\\s*((?:\\w+::)*)' + ident + '\\s*,?\\s*\\)', 'g');
  let found = false;
  for (const other of fn ? [file] : FILES.values()) {
    for (const u of other.src.matchAll(useRe)) {
      if (!other.A.isCode[u.index] || inRanges(other.tests, u.index)) continue;
      if (!refersTo(file, other, u[1], ident)) continue;
      const useFn = enclosingFn(other, u.index);
      if (!useFn || (fn && (fn !== useFn || u.index <= lit.end))) continue;
      const end = u.index + u[0].length - 1;
      addWriter(other, useFn, { text: lit.text, start: u.index, end }, end);
      found = true;
    }
  }
  return found;
}

for (const file of FILES.values()) {
  for (const lit of file.A.strings) {
    if (inRanges(file.tests, lit.start)) continue;
    if (!/^\s*(INSERT\s+INTO|UPDATE)\b/i.test(lit.text)) continue;
    const fn = enclosingFn(file, lit.start);
    const decl = /\b(?:const|let(?:\s+mut)?)\s+(\w+)\s*(?::\s*&(?:'static\s+)?str\s*)?=\s*$/.exec(
      codeSlice(file, Math.max(0, lit.start - 100), lit.start));
    if (decl && addNamedUses(file, fn, lit, decl[1])) continue;
    if (fn) addWriter(file, fn, lit, lit.end);
  }
}
if (WRITERS.length === 0) die(2, `CANNOT VERIFY: zero INSERT/UPDATE writers scanned from ${BACKEND_SRC_REL}`);
// sqlx creates and updates this bookkeeping table itself. It is not a profile table
// and no migration declares it.
const SQLX_BOOKKEEPING = new Set(['_sqlx_migrations']);
for (const w of WRITERS) {
  if (SQLX_BOOKKEEPING.has(w.table)) continue;
  if (!TABLES.has(w.table)) die(1, `INVENTORY RED: ${w.file.rel}::${w.fn.ident} writes a table the schema does not declare (${w.table})`);
  for (const a of w.assignments) if (!TABLES.get(w.table).columns.has(a.column)) die(1, `INVENTORY RED: ${w.file.rel}::${w.fn.ident} writes ${w.table}.${a.column}, which the schema does not declare`);
}

// Operator scripts: SQL run by hand on the box. A script that fetches over the wire before
// writing (curl/wget) writes third-party data; any other script writes an operator decision
// or a replay of the service's own store. Three statement shapes are read: INSERT, UPDATE,
// and a psql copy (`\copy app.T (cols) FROM...`), including the shell-variable form where
// the table iterates an array and the column list comes from a `T) echo "..."` case arm.
const SCRIPT_WRITES = [];
function walkSh(dir, acc) {
  for (const e of readdirSync(dir).sort()) {
    const p = path.join(dir, e);
    if (statSync(p).isDirectory()) walkSh(p, acc);
    else if (e.endsWith('.sh')) acc.push(p);
  }
  return acc;
}
const deployDir = path.join(ROOT, DEPLOY_REL);
if (!existsSync(deployDir)) die(2, `CANNOT VERIFY: scan input missing: ${DEPLOY_REL}`);
const shFiles = walkSh(deployDir, []);
if (shFiles.length === 0) die(2, `CANNOT VERIFY: zero operator scripts under ${DEPLOY_REL}, so the operator-script scan grades nothing`);
for (const abs of shFiles) {
  const rel = path.relative(ROOT, abs).split(path.sep).join('/');
  const text = readFileSync(abs, 'utf8').replace(/\r\n/g, '\n');
  const fetches = /\b(curl|wget)\b/.test(text);
  const record = (table, column, statement, expr) => {
    if (SQLX_BOOKKEEPING.has(table)) return;
    if (!SOURCES.includes(rel)) SOURCES.push(rel);
    if (!TABLES.has(table)) die(1, `INVENTORY RED: ${rel} writes a table the schema does not declare (${table})`);
    if (!TABLES.get(table).columns.has(column)) die(1, `INVENTORY RED: ${rel} writes ${table}.${column}, which the schema does not declare`);
    SCRIPT_WRITES.push({ script: rel, table, column, statement, expr, fetches });
  };
  // Qualified or not: `UPDATE app.t SET` and `UPDATE t SET` both write t. An unknown table or
  // column is a cross-check failure (exit 1), never a silent skip.
  for (const m of text.matchAll(/\b(INSERT INTO|UPDATE)\s+(?:app\.)?[a-z_]+[\s\S]*?;/g)) {
    const parsed = parseSqlWrite(m[0]);
    if (!parsed || parsed.arityMismatch) continue;
    for (const a of parsed.assignments) record(parsed.table, a.column, parsed.statement, a.expr);
  }
  const shellArrays = [...text.matchAll(/^\s*[A-Z_]+=\(([^)]*)\)/gm)].flatMap((m) => m[1].split(/\s+/).filter(Boolean));
  const caseColumns = new Map();
  for (const m of text.matchAll(/^\s*([a-z_][a-z0-9_]*)\)\s*echo\s+"([a-z_][a-z0-9_, ]*)"/gm)) caseColumns.set(m[1], m[2].split(',').map((s) => s.trim()).filter(Boolean));
  for (const m of text.matchAll(/\\+copy\s+(?:app\.)?(\$?[A-Za-z_][A-Za-z0-9_]*)\s*\(\s*(\$?[A-Za-z_][A-Za-z0-9_, ]*)\s*\)/g)) {
    const tablesHit = m[1].startsWith('$') ? shellArrays.filter((t) => TABLES.has(t)) : [m[1]];
    for (const t of tablesHit) {
      const cols = m[2].startsWith('$') ? (caseColumns.get(t) || []) : m[2].split(',').map((s) => s.trim()).filter(Boolean);
      for (const c of cols) record(t, c, 'copy', 'bulk load from a file this script prepared');
    }
  }
}

// ---- the call graph: qualified call sites, liveness from main and the routes -----------------

const CALL_SITES = new Map();
/** Every call site of a fn F defined in defFile: a module-qualified call anywhere, a bare call
 *  in its own file or in a file that imports it, a method call only when F takes self. Never
 *  inside tests. Each site carries its position, so bindings made after it cannot feed it. */
function callSites(fnName, defFile) {
  const key = `${defFile.rel}::${fnName}`;
  if (CALL_SITES.has(key)) return CALL_SITES.get(key);
  const out = [];
  const hasSelf = defFile.fns.some((f) => f.ident === fnName && f.params[0] && f.params[0].self);
  const re = new RegExp(`(?<![A-Za-z0-9_])${fnName}\\s*\\(`, 'g');
  for (const file of FILES.values()) {
    for (const m of file.src.matchAll(re)) {
      const at = m.index;
      if (!file.A.isCode[at] || inRanges(file.tests, at)) continue;
      const before = file.src.slice(Math.max(0, at - 40), at);
      if (/\bfn\s*$/.test(before)) continue;
      const qualified = new RegExp(`(?:^|[^A-Za-z0-9_])(?:crate::)?${defFile.module}::$`).test(before);
      const method = file.src[at - 1] === '.';
      const bare = !method && !/::\s*$/.test(before);
      const ok = qualified || (method && hasSelf) || (bare && (file === defFile || file.imports.has(`${defFile.module}::${fnName}`)));
      if (!ok) continue;
      const caller = enclosingFn(file, at);
      if (!caller) continue;
      const open = at + m[0].length - 1;
      const close = file.A.closeOf.get(open);
      if (close === undefined) continue;
      out.push({ file, caller, at, args: splitTop(codeSlice(file, open + 1, close)), method });
    }
  }
  out.sort((a, b) => cmpStr(a.file.rel, b.file.rel) || a.at - b.at);
  CALL_SITES.set(key, out);
  return out;
}

const LIVE = new Map();
const LIVE_VISITING = new Set();
/** A fn is live when it is main, a routed handler, or called from a live fn. */
function isLive(file, fn) {
  const key = `${file.rel}::${fn.ident}`;
  if (LIVE.has(key)) return LIVE.get(key);
  if (LIVE_VISITING.has(key)) return false;
  if ((file.rel === MAIN_REL && fn.ident === 'main') || ROUTED.has(fn.ident)) { LIVE.set(key, true); return true; }
  LIVE_VISITING.add(key);
  const live = callSites(fn.ident, file).some((s) => isLive(s.file, s.caller));
  LIVE_VISITING.delete(key);
  if (live) LIVE.set(key, true);
  return live;
}

// ---- the classifier ----------------------------------------------------------------------------

const fnKey = (file, fn) => `${file.rel}::${fn.ident}`;
const isHandler = (fn) => fn.params.some((p) => p.extractor);
const MEMO = new Map();
const IN_PROGRESS = new Set();
const MAX_HOPS = 40;
const MAX_INLINE = 4;
const LIT = { provenance: 'covex-derived', resolution: 'literal' };
let envCounter = 0;
const ROOT_ENV = { ident: envCounter++, overrides: new Map(), inlineDepth: 0 };
const joinedOf = (segs) => segs.filter((x) => x !== 'crate').join('::');

function combine(results) {
  let list = results.filter(Boolean);
  if (list.length === 0) return null;
  // A literal is inert beside a real origin: "{}:0" beside a txid does not make the ident a literal.
  const real = list.filter((r) => r.resolution !== 'literal');
  if (real.length) list = real;
  const worst = leastTrusted(list.map((r) => r.provenance));
  // Among ties, a traced origin explains more than a fallback.
  const isFb = (r) => /\bfallback:/.test(r.resolution);
  const pick = list.filter((r) => r.provenance === worst).sort((a, b) => (isFb(a) - isFb(b)) || cmpStr(a.resolution, b.resolution))[0];
  return { provenance: worst, resolution: pick.resolution };
}

const fallback = (file, fn, why) => {
  if (isHandler(fn)) return { provenance: 'user-supplied', resolution: `fallback:${why}:handler` };
  const mods = [];
  if (ATTESTOR_MODULES.has(file.module)) mods.push('resolver-attested');
  if (/\bwrpc::|\bRpc[A-Z]|\bcrate::wrpc\b/.test(file.src)) mods.push('chain-derived');
  for (const fnName of ATTESTOR_NETWORK_FNS.keys()) if (new RegExp(`(?<![A-Za-z0-9_])${fnName}\\s*\\(`).test(file.src)) { mods.push('resolver-attested'); break; }
  return { provenance: mods.length ? leastTrusted(mods) : 'covex-derived', resolution: `fallback:${why}:module` };
};

function classifyParam(file, fn, argIndex, depth) {
  const key = `${fnKey(file, fn)}#${argIndex}`;
  if (MEMO.has(key)) return MEMO.get(key);
  if (IN_PROGRESS.has(key)) return fallback(file, fn, 'cycle');
  if (depth > MAX_HOPS) return fallback(file, fn, 'depth');
  IN_PROGRESS.add(key);
  const param = fn.params[argIndex];
  let result;
  if (!param) result = fallback(file, fn, 'no-such-param');
  else if (param.extractor) result = { provenance: 'user-supplied', resolution: `extractor:${param.idents.join('|') || param.typeHead}` };
  else if (isRpcType(param.type)) result = { provenance: 'chain-derived', resolution: 'param-type:rpc-client' };
  else {
    const sites = callSites(fn.ident, file).filter((s) => isLive(s.file, s.caller));
    const results = [];
    for (const site of sites) {
      const shift = site.method && fn.params[0] && fn.params[0].self ? 1 : 0;
      const arg = site.args[argIndex - shift];
      if (arg === undefined) continue;
      const r = classifyExpr(site.file, site.caller, arg, depth + 1, ROOT_ENV, site.at);
      if (r) results.push({ provenance: r.provenance, resolution: `${fnKey(site.file, site.caller)} > ${r.resolution}` });
    }
    result = combine(results) || fallback(file, fn, sites.length ? 'untraceable-args' : 'no-live-callers');
  }
  IN_PROGRESS.delete(key);
  MEMO.set(key, result);
  return result;
}

/** The contents of a static store: everything any live fn inserted into it. */
const STATIC_STORE_MEMO = new Map();
function staticStoreValue(storeName, depth) {
  if (STATIC_STORE_MEMO.has(storeName)) return STATIC_STORE_MEMO.get(storeName);
  STATIC_STORE_MEMO.set(storeName, null);
  const results = [];
  const re = new RegExp(`(?<![A-Za-z0-9_])${storeName}\\s*\\(\\s*\\)`, 'g');
  for (const file of FILES.values()) {
    for (const m of file.src.matchAll(re)) {
      const at = m.index;
      if (!file.A.isCode[at] || inRanges(file.tests, at)) continue;
      const caller = enclosingFn(file, at);
      if (!caller || !isLive(file, caller)) continue;
      // The statement this access sits in, up to its ';' at depth 0.
      let end = at;
      for (; end < file.src.length; end++) {
        if (!file.A.isCode[end]) continue;
        const ch = file.src[end];
        if (ch === '(' || ch === '[' || ch === '{') { end = file.A.closeOf.get(end); continue; }
        if (ch === ';') break;
      }
      const stmt = codeSlice(file, at, end);
      const ins = /\.insert\s*\(/.exec(stmt);
      if (!ins) continue;
      const open = ins.index + ins[0].length - 1;
      const close = closeIn(stmt, open);
      if (close < 0) continue;
      for (const arg of splitTop(stmt.slice(open + 1, close))) {
        const r = classifyExpr(file, caller, arg, depth + 1, ROOT_ENV, at);
        if (r) results.push({ provenance: r.provenance, resolution: `static-store:${storeName} <- ${fnKey(file, caller)} > ${r.resolution}` });
      }
    }
  }
  const c = combine(results);
  STATIC_STORE_MEMO.set(storeName, c);
  return c;
}

/** A bare identifier at the root of a chain: override (inlined arg), extractor, parameter,
 *  local bound before this use, or nothing. */
function classifyRoot(file, fn, ident, depth, env, at) {
  if (env.overrides.has(ident)) {
    const ov = env.overrides.get(ident);
    const r = classifyExpr(ov.file, ov.fn, ov.text, depth + 1, ov.env, ov.at);
    return r ? { provenance: r.provenance, resolution: `inline-arg:${ident} > ${r.resolution}` } : null;
  }
  const pIdx = fn.params.findIndex((p) => p.idents.includes(ident));
  if (pIdx >= 0) {
    const p = fn.params[pIdx];
    if (p.extractor) return { provenance: 'user-supplied', resolution: `extractor:${ident}` };
    if (isRpcType(p.type)) return { provenance: 'chain-derived', resolution: `param-type:rpc-client:${ident}` };
    if (isInfraType(p.type)) return null;
    if (env.inlineDepth > 0) return null; // an inlined fn's other params are not in play
    const r = classifyParam(file, fn, pIdx, depth);
    return { provenance: r.provenance, resolution: `param:${ident} > ${r.resolution}` };
  }
  const locals = localBindings(file, fn);
  if (locals.has(ident)) {
    if (depth > MAX_HOPS) return fallback(file, fn, 'depth');
    const key = `${fnKey(file, fn)}@${ident}@${env.ident}`;
    if (IN_PROGRESS.has(key)) return null;
    IN_PROGRESS.add(key);
    const all = locals.get(ident);
    const before = at === null ? all : all.filter((b) => b.pos < at);
    // An initializer is read at its own end, so the arm bindings inside it are in scope and
    // a same-named binding made later in the fn is not.
    const c = combine((before.length ? before : all).map((b) => classifyExpr(file, fn, b.init, depth + 1, env, b.end)));
    IN_PROGRESS.delete(key);
    return c ? { provenance: c.provenance, resolution: `local:${ident} > ${c.resolution}` } : fallback(file, fn, `local:${ident}`);
  }
  return null;
}

/** True when a statement leaves the enclosing value expression without producing it. */
const diverges = (stmt) => /^(return|continue|break)\b/.test(stmt.trim());

/** Every `return X` expression inside a statement, however deeply nested. */
function returnExprs(text) {
  const out = [];
  for (const m of text.matchAll(/\breturn\b/g)) {
    let i = m.index + 6;
    const start = i;
    for (; i < text.length; i++) {
      const ch = text[i];
      if (ch === '(' || ch === '[' || ch === '{') { const c = closeIn(text, i); if (c < 0) break; i = c; continue; }
      if (ch === '"') { let j = i + 1; while (j < text.length && text[j] !== '"') { if (text[j] === '\\') j++; j++; } i = j; continue; }
      if (ch === ';' || ch === '}') break;
    }
    const e = text.slice(start, i).trim();
    if (e) out.push(e);
  }
  return out;
}

/** The value of a block: its tail expression (a block that ends in ';' has none). Statements
 *  before the tail are earlier effects, except `return X`, which is a value when the block is a
 *  fn body (returnsAreValues) and a divergence when the block is an arm or a branch. */
function blockValue(file, fn, inner, depth, env, at, returnsAreValues) {
  const stmts = splitTop(inner, ';');
  const hasTail = !/;\s*$/.test(inner) && stmts.length > 0;
  const parts = [];
  let diverged = false;
  stmts.forEach((raw, i) => {
    const st = raw.trim();
    if (!st) return;
    const isTail = hasTail && i === stmts.length - 1;
    if (/^(continue|break)\b/.test(st)) { diverged = true; return; }
    if (/^return\b/.test(st)) {
      if (returnsAreValues) parts.push(classifyExpr(file, fn, st.replace(/^return\b/, ''), depth, env, at));
      else diverged = true;
      return;
    }
    if (isTail && !/^let\b/.test(st)) { parts.push(classifyExpr(file, fn, st, depth, env, at)); return; }
    if (returnsAreValues) for (const r of returnExprs(st)) parts.push(classifyExpr(file, fn, r, depth, env, at));
  });
  return { value: combine(parts), diverged };
}

// An argument may contain a closure block before the arms, especially after
// rustfmt. Ignore nested calls, indexing, strings and comments when finding
// the brace at the outer level of the match expression.
function matchOpen(text) {
  const scan = analyzeRust(text);
  if (!scan) return -1;
  for (let i = 0; i < text.length; i++) {
    if (!scan.isCode[i]) continue;
    if (text[i] === '(' || text[i] === '[') i = scan.closeOf.get(i);
    else if (text[i] === '{') return i;
  }
  return -1;
}

/** Arms of `match X { P => body,... }`: [{ pattern, body }] split at depth 0. */
function matchArms(block) {
  const arms = [];
  let i = 0;
  let armStart = 0;
  const skipStrAt = (j) => { let k = j + 1; while (k < block.length && block[k] !== '"') { if (block[k] === '\\') k++; k++; } return k + 1; };
  while (i < block.length) {
    const ch = block[i];
    if (ch === '"') { i = skipStrAt(i); continue; }
    if (ch === '(' || ch === '[' || ch === '{') { const c = closeIn(block, i); i = c < 0 ? block.length : c + 1; continue; }
    if (ch === '=' && block[i + 1] === '>') {
      const pattern = block.slice(armStart, i);
      let s = i + 2;
      const bodyStart = s;
      while (s < block.length) {
        const c2 = block[s];
        if (c2 === '"') { s = skipStrAt(s); continue; }
        if (c2 === '(' || c2 === '[') { const c = closeIn(block, s); s = c < 0 ? block.length : c + 1; continue; }
        if (c2 === '{') {
          const c = closeIn(block, s);
          const before = block.slice(bodyStart, s);
          s = c < 0 ? block.length : c + 1;
          if (/^\s*$/.test(before)) break; // a block body ends the arm
          continue;
        }
        if (c2 === ',') break;
        s++;
      }
      arms.push({ pattern: pattern.trim(), body: block.slice(bodyStart, s).trim() });
      i = s + 1;
      armStart = i;
      continue;
    }
    i++;
  }
  return arms;
}

/** Inline an in-tree helper: its body with the caller's argument expressions bound to its
 *  parameters; a branching body is a service decision and votes covex-derived. */
function inlineCall(file, fn, callee, argTexts, depth, env, at) {
  if (env.inlineDepth >= MAX_INLINE || callee === fn) return null;
  const key = `inline|${fnKey(callee.file, callee)}|${fnKey(file, fn)}|${env.ident}|${at}|${argTexts.join('	')}`;
  if (MEMO.has(key)) return MEMO.get(key);
  if (IN_PROGRESS.has(key)) return null;
  IN_PROGRESS.add(key);
  const overrides = new Map();
  const params = callee.params.filter((p) => !p.self);
  params.forEach((p, i) => { if (argTexts[i] !== undefined) for (const ident of p.idents) overrides.set(ident, { file, fn, text: argTexts[i], env, at }); });
  const env2 = { ident: envCounter++, overrides, inlineDepth: env.inlineDepth + 1 };
  const body = callee.file.src.slice(callee.bodyStart + 1, callee.bodyEnd);
  const parts = [blockValue(callee.file, callee, body, depth + 1, env2, callee.bodyEnd, true).value];
  const codeBody = body.replace(/"(?:\\.|[^"\\])*"/g, '""').replace(/\/\/.*$/gm, '');
  if (/\b(if|match)\b/.test(codeBody)) parts.push({ provenance: 'covex-derived', resolution: `service-decision:${callee.ident}` });
  const r = combine(parts);
  IN_PROGRESS.delete(key);
  const result = r ? { provenance: r.provenance, resolution: `inline:${callee.ident} > ${r.resolution}` } : null;
  MEMO.set(key, result);
  return result;
}

/** Classify one expression under the RECEIVER / SOURCE / VALUES / DECISION rules. `at` is the
 *  code offset the expression sits at (null when unknown), so that only bindings made before
 *  it can feed it. */
function classifyExpr(file, fn, exprText, depth, env, at) {
  const s = exprText.trim().replace(/^(?:&\s*(?:mut\s+)?|\*|mut\s+)+/, '').trim();
  if (!s) return null;
  const memoKey = `${fnKey(file, fn)}|${env.ident}|${at}|${s}`;
  if (MEMO.has(memoKey)) return MEMO.get(memoKey);
  const result = classifyExprInner(file, fn, s, depth, env, at);
  MEMO.set(memoKey, result);
  return result;
}

function classifyExprInner(file, fn, s, depth, env, at) {
  const n = s.length;
  const values = (list) => combine(list.map((a) => classifyExpr(file, fn, a, depth, env, at)));
  // match X { arms }: the non-diverging arm bodies are the value. When an arm gives a bare
  // literal the match is a lookup table and X selects the answer, so X votes too (a table
  // keyed by a stranger's string is the stranger's choice); when every arm passes a binding
  // through, X is only the thing being unpacked and the bindings already carry it.
  const isLiteral = (r) => r && r.resolution === 'literal';
  if (/^match\b/.test(s)) {
    const open = matchOpen(s);
    const close = open < 0 ? -1 : closeIn(s, open);
    if (close > 0) {
      const parts = [];
      for (const arm of matchArms(s.slice(open + 1, close))) {
        const body = arm.body;
        const isBlock = /^\{[\s\S]*\}$/.test(body) && closeIn(body, 0) === body.length - 1;
        const bv = isBlock ? blockValue(file, fn, body.slice(1, -1), depth, env, at, false) : { value: diverges(body) ? null : classifyExpr(file, fn, body, depth, env, at), diverged: diverges(body) };
        if (!bv.diverged) parts.push(bv.value);
      }
      if (parts.some(isLiteral) || parts.every((p) => p === null)) parts.push(classifyExpr(file, fn, s.slice(5, open), depth, env, at));
      return combine(parts);
    }
  }
  // if COND { A } else { B }: the non-diverging blocks are the value; a condition selects
  // only when some branch is a bare literal (the same lookup-table rule as match).
  if (/^(if|else)\b/.test(s)) {
    const parts = [];
    const conds = [];
    let i = 0;
    while (i < n) {
      const open = s.indexOf('{', i);
      if (open < 0) break;
      const close = closeIn(s, open);
      if (close < 0) break;
      const cond = s.slice(i, open).replace(/^\s*(else\s+)?(if\s+)?(let\s+)?/, '').trim();
      if (cond) conds.push(cond);
      const bv = blockValue(file, fn, s.slice(open + 1, close), depth, env, at, false);
      if (!bv.diverged) parts.push(bv.value);
      i = close + 1;
    }
    if (parts.some(isLiteral) || parts.every((p) => p === null)) for (const c of conds) parts.push(classifyExpr(file, fn, c, depth, env, at));
    return combine(parts) || fallback(file, fn, 'if-without-value');
  }
  if (/^(loop|while|for)\b/.test(s)) return null;
  if (/^return\b/.test(s)) return classifyExpr(file, fn, s.replace(/^return\b/, ''), depth, env, at);
  const blockAt = /^(?:async\s+move|async|unsafe)?\s*\{/.exec(s);
  if (blockAt && closeIn(s, s.indexOf('{')) === n - 1) return blockValue(file, fn, s.slice(s.indexOf('{') + 1, -1), depth, env, at, false).value;

  const parts = [];
  let inert = false;
  let i = 0;
  const skipWs = () => { while (i < n && /\s/.test(s[i])) i++; };
  const readIdent = () => { const m = /^[A-Za-z_][A-Za-z0-9_]*/.exec(s.slice(i)); if (!m) return null; i += m[0].length; return m[0]; };
  const readNumber = () => { while (i < n && /[0-9_.xa-fA-FuUiI]/.test(s[i])) i++; };
  const skipGenerics = () => { if (s[i] === '<') { let d = 0; for (; i < n; i++) { if (s[i] === '<') d++; else if (s[i] === '>') { d--; if (d === 0) { i++; break; } } } } };
  const argsOf = (open) => { const c = closeIn(s, open); if (c < 0) { i = n; return []; } const inner = s.slice(open + 1, c); i = c + 1; return splitTop(inner); };
  const skipStr = () => { let j = i + 1; while (j < n && s[j] !== '"') { if (s[j] === '\\') j++; j++; } i = j + 1; };
  // Consume `.field`, `.method(args)`, `[argIndex]`, `?`, `.await`, `as T` after a root; the root's
  // result is widened only by alternative-method arguments (unwrap_or and kin).
  const postfix = (root) => {
    let r = root;
    for (;;) {
      skipWs();
      if (s[i] === '?') { i++; continue; }
      if (s[i] === '[') { argsOf(i); continue; }
      if (/^as\s/.test(s.slice(i)) && /\s/.test(s[i - 1] || ' ')) { i += 3; skipWs(); readIdent(); skipGenerics(); continue; }
      if (s[i] !== '.') break;
      i++;
      skipWs();
      if (/^await\b/.test(s.slice(i))) { i += 5; continue; }
      if (/^[0-9]/.test(s[i] || '')) { readNumber(); continue; }
      const method = readIdent();
      if (!method) break;
      skipWs();
      if (s.startsWith('::', i)) { i += 2; skipGenerics(); skipWs(); }
      if (s[i] === '(') {
        const a = argsOf(i);
        if (ALTERNATIVE_METHODS.has(method)) r = combine([r, values(a)]);
      }
    }
    return r;
  };
  while (i < n) {
    const ch = s[i];
    const prev = s[i - 1] || ' ';
    if (ch === '"') { skipStr(); inert = true; postfix(null); continue; }
    if (/[0-9]/.test(ch) && !/[A-Za-z0-9_]/.test(prev)) { readNumber(); inert = true; postfix(null); continue; }
    if (ch === '\'' && CHAR_LIT.test(s.slice(i))) { i += CHAR_LIT.exec(s.slice(i))[0].length; inert = true; continue; }
    if (/[A-Za-z_]/.test(ch) && !/[A-Za-z0-9_]/.test(prev)) {
      const segs = [readIdent()];
      skipWs();
      while (s.startsWith('::', i)) { i += 2; skipWs(); if (s[i] === '<') { skipGenerics(); skipWs(); continue; } const ident = readIdent(); if (!ident) break; segs.push(ident); skipWs(); }
      const head = segs[segs.length - 1];
      const pathHeads = segs.slice(0, -1).filter((x) => x !== 'crate' && x !== 'self' && x !== 'super');
      if (s[i] === '!') {
        // A macro transforms its arguments, including the {ident} captures of a format string;
        // log macros store nothing; include_str is a constant.
        i++;
        skipWs();
        if (s[i] === '(' || s[i] === '[' || s[i] === '{') {
          const a = argsOf(i);
          if (LOG_MACROS.has(head)) continue;
          if (head === 'include_str' || head === 'include_bytes' || head === 'concat' || head === 'env') { parts.push(postfix({ provenance: 'covex-derived', resolution: `service-constant:${head}!` })); continue; }
          const captured = [];
          if (FORMAT_MACROS.has(head) && a[0] && a[0].startsWith('"')) for (const c of a[0].matchAll(/(?<!\{)\{([a-z_][a-z0-9_]*)(?::[^}]*)?\}(?!\})/g)) captured.push(c[1]);
          const v = values([...a, ...captured]);
          if (v) parts.push(postfix(v)); else { inert = true; postfix(null); }
        }
        continue;
      }
      if (s[i] === '(') {
        const a = argsOf(i);
        let r = null;
        const joined = segs.join('::');
        const inTreeModule = pathHeads.length === 0 || FILES.has(`${BACKEND_SRC_REL}/${pathHeads[0]}.rs`);
        const candidates = inTreeModule ? (FN_INDEX.get(head) || []).filter((c) => !isHandler(c) && (pathHeads.length === 0 || c.file.module === pathHeads[0])) : [];
        const storeAsync = pathHeads.length && STORE_HEADS.has(pathHeads[0]) && (pathHeads[0] !== 'db' || candidates.length === 0 || candidates.some((c) => c.isAsync));
        if (storeAsync) r = { provenance: 'covex-derived', resolution: `store-lookup:${joined}` };
        else if (pathHeads.length && CONFIG_HEADS.has(pathHeads[0])) r = { provenance: 'covex-derived', resolution: `config-lookup:${joined}` };
        else if (pathHeads.length && NODE_HEADS.has(pathHeads[0])) r = { provenance: 'chain-derived', resolution: `node-call:${joined}` };
        else if (CLOCK_PATHS.test(joined)) r = { provenance: 'covex-derived', resolution: 'clock' };
        else if (ATTESTOR_NETWORK_FNS.has(head) && (pathHeads.length === 0 || ATTESTOR_MODULES.has(pathHeads[0]))) r = { provenance: 'resolver-attested', resolution: `attestor:${ATTESTOR_NETWORK_FNS.get(head)}::${head}` };
        else if (RPC_RETURNING.has(head) && inTreeModule) r = { provenance: 'chain-derived', resolution: `rpc-client-from:${head}` };
        else if (STATIC_STORES.has(head) && inTreeModule && a.length === 0) r = staticStoreValue(head, depth) || fallback(file, fn, `static-store:${head}`);
        else if (candidates.length === 1 && /^[a-z]/.test(head)) r = inlineCall(file, fn, candidates[0], a, depth, env, at) || values(a);
        else if (pathHeads.length && !inTreeModule && !CONSTRUCTORS.has(head)) r = values(a) || { provenance: 'covex-derived', resolution: `external-call:${joined}` };
        else r = values(a);
        if (r) parts.push(postfix(r)); else { inert = true; postfix(null); }
        continue;
      }
      if (RUST_KEYWORDS.has(head) || INERT_IDENTS.has(head)) { if (INERT_IDENTS.has(head) || head === 'true' || head === 'false') inert = true; postfix(null); continue; }
      if (segs.length > 1 || /^[A-Z]/.test(head)) {
        // A path or a bare uppercase identifier that is not a call: a constant, a variant or a type.
        if (/^[A-Z][A-Z0-9_]+$/.test(head)) parts.push(postfix({ provenance: 'covex-derived', resolution: `service-constant:${joinedOf(segs)}` }));
        else { inert = true; postfix(null); }
        if (s[i] === '{') { const a = argsOf(i); const v = values(a.map((f) => f.replace(/^[a-z_][a-z0-9_]*\s*:\s*/, ''))); if (v) parts.push(v); }
        continue;
      }
      const root = classifyRoot(file, fn, head, depth, env, at);
      const r = postfix(root);
      if (r) parts.push(r);
      continue;
    }
    if (ch === '(' || ch === '[') {
      const a = argsOf(i);
      const v = values(a);
      const r = postfix(v);
      if (r) parts.push(r); else inert = true;
      continue;
    }
    if (ch === '{') {
      const c = closeIn(s, i);
      const inner = s.slice(i + 1, c < 0 ? n : c);
      i = c < 0 ? n : c + 1;
      const bv = blockValue(file, fn, inner, depth, env, at, false);
      const r = postfix(bv.value);
      if (r) parts.push(r);
      continue;
    }
    if (ch === '|') {
      const c = s.indexOf('|', i + 1);
      i = c < 0 ? n : c + 1;
      continue;
    }
    i++;
  }
  return combine(parts) || (inert ? LIT : fallback(file, fn, 'opaque-expr'));
}

// ---- optional: show the bindings the tracer sees for one fn (a reviewer's aid) ----------------

const DUMP = argOf('--dump-locals', null);
if (DUMP) {
  const [rel, fnName] = DUMP.split('::');
  const file = FILES.get(rel);
  const fn = file && file.fns.find((f) => f.ident === fnName);
  if (!fn) die(2, `CANNOT VERIFY: no fn ${DUMP} in the scanned tree`);
  for (const [ident, list] of [...localBindings(file, fn).entries()].sort((a, b) => cmpStr(a[0], b[0]))) {
    for (const b of list) console.log(`${ident} @${b.pos}..${b.end}: ${b.init.replace(/\s+/g, ' ').slice(0, 160)}`);
  }
  process.exit(0);
}

// ---- assemble the inventory --------------------------------------------------------------------

const ADDRESS_COLUMN = /(^|_)addr(ess)?$/;
const tables = [];
const summary = { by_provenance: Object.fromEntries(PROVENANCE.map((p) => [p, 0])), user_supplied: [], resolver_attested: [], chain_derived: [], fallback_resolutions: [], unwritten: [], unreachable_writers: [], writer_arity_mismatches: [] };

for (const [tableName, t] of [...TABLES.entries()].sort((a, b) => cmpStr(a[0], b[0]))) {
  const columns = [];
  for (const [colName, col] of t.columns) {
    const paths = [];
    for (const w of WRITERS.filter((w) => w.table === tableName)) {
      if (w.arityMismatch) { summary.writer_arity_mismatches.push(`${fnKey(w.file, w.fn)} -> ${tableName}`); continue; }
      const reachable = isLive(w.file, w.fn);
      if (!reachable) summary.unreachable_writers.push(fnKey(w.file, w.fn));
      for (const a of w.assignments.filter((a) => a.column === colName)) {
        let r;
        let value;
        if (a.value.sourceType === 'bind') {
          value = a.value.bind === null ? `$${a.value.index} (unmapped bind)` : `$${a.value.index} <- ${a.value.bind.text}`;
          r = a.value.bind === null ? fallback(w.file, w.fn, 'unmapped-bind') : classifyExpr(w.file, w.fn, a.value.bind.text, 0, ROOT_ENV, a.value.bind.pos);
        } else if (a.value.sourceType === 'bind-derived') {
          value = `${a.value.expr} <- [${a.value.binds.map((x) => (x ? x.text : '(unmapped)')).join(', ')}]`;
          r = combine(a.value.binds.map((x) => (x === null ? fallback(w.file, w.fn, 'unmapped-bind') : classifyExpr(w.file, w.fn, x.text, 0, ROOT_ENV, x.pos)))) || fallback(w.file, w.fn, 'unmapped-bind');
        } else {
          value = `sql: ${a.value.expr}`;
          r = { provenance: 'covex-derived', resolution: 'sql-literal' };
        }
        if (!r) r = fallback(w.file, w.fn, 'no-value');
        // The origin is the outermost fn the trace passed through (the last one named in it):
        // a routed handler, a background loop, or the writer itself when nothing called it.
        const hops = [...r.resolution.matchAll(/backend\/src\/(?:[a-z_0-9]+\/)*[a-z_0-9]+\.rs::[A-Za-z_0-9]+/g)].map((x) => x[0]);
        const origin = hops.length ? hops[hops.length - 1] : fnKey(w.file, w.fn);
        paths.push({ writer: fnKey(w.file, w.fn), statement: w.statement, reachable, origin, value, provenance: r.provenance, resolution: r.resolution });
      }
    }
    for (const mw of migrationWrites.filter((m) => m.table === tableName && m.column === colName)) {
      paths.push({ writer: `${mw.migration}::migration-body`, statement: 'update', reachable: true, origin: mw.migration, value: `sql: ${mw.expr}`, provenance: 'covex-derived', resolution: 'migration-data-fix' });
    }
    for (const sw of SCRIPT_WRITES.filter((m) => m.table === tableName && m.column === colName)) {
      paths.push({ writer: `${sw.script}::operator-script`, statement: sw.statement, reachable: true, origin: sw.script, value: `sql: ${sw.expr}`, provenance: sw.fetches ? 'resolver-attested' : 'covex-derived', resolution: sw.fetches ? 'operator-script:remote-fetch' : 'operator-script:hand-run' });
    }
    paths.sort((a, b) => cmpStr(a.writer, b.writer) || cmpStr(a.value, b.value));
    const voting = paths.filter((p) => p.reachable);
    const provenance = voting.length ? leastTrusted(voting.map((p) => p.provenance)) : 'covex-derived';
    const has_writer = voting.length > 0;
    columns.push({
      column: colName,
      sql_type: col.sql_type,
      not_null: col.not_null,
      default_sql: col.default_sql,
      primary_key: col.primary_key,
      declared_in: col.declared_in,
      sql_comment: col.sql_comment,
      provenance,
      trust_label: CLASSES[provenance].trust_label,
      has_writer,
      write_paths: paths,
    });
    summary.by_provenance[provenance]++;
    const qual = `${tableName}.${colName}`;
    if (provenance === 'user-supplied') summary.user_supplied.push(qual);
    if (provenance === 'resolver-attested') summary.resolver_attested.push(qual);
    if (provenance === 'chain-derived') summary.chain_derived.push(qual);
    if (!has_writer) summary.unwritten.push(qual);
    if (voting.some((p) => /\bfallback:/.test(p.resolution))) summary.fallback_resolutions.push(qual);
  }
  const address_columns = columns.map((c) => c.column).filter((c) => ADDRESS_COLUMN.test(c));
  tables.push({ table: tableName, declared_in: t.declared_in, address_columns, column_count: columns.length, columns });
}

const resolver_fields = [];
for (const s of NAME_RESOLVER.structs) {
  for (const f of s.fields) {
    resolver_fields.push({ field: f.field, struct_name: s.struct_name, rust_type: f.rust_type, provenance: 'resolver-attested', trust_label: CLASSES['resolver-attested'].trust_label });
  }
}
if (resolver_fields.length === 0) die(2, `CANNOT VERIFY: the ident resolver module ${NAME_RESOLVER.module} declares no struct fields to inventory`);

const inventory = {
  inventory_version: 1,
  generated_by: 'scripts/generate-profile-field-inventory.mjs',
  generated_from: [...SOURCES].sort(),
  test_only_modules_excluded: [...testOnlyModules].sort().map((f) => `${BACKEND_SRC_REL}/${f}`),
  trust_order_most_to_least: PROVENANCE,
  provenance_classes: CLASSES,
  classification_rules: [
    'A column takes the least trusted provenance among every LIVE path that writes it; a writer that is neither routed nor called from main is listed with reachable=false and does not vote.',
    'A written value is traced positionally: bind list, writer parameter, live caller argument, local binding made before the use (let, assignment, for, if-let, match arm, tuple destructuring, container insert, static store), inlined helper body, until a structural origin is reached.',
    'RECEIVER rule: a method call or field access inherits the provenance of its receiver; the call arguments are lookup keys. SOURCE rule: a call into the store (an async fn of db::, anything of sqlx::), the service configuration (pricing::, site_config::), the node (wrpc::, or a function that returns the rpc client), an attestor module\'s remote function, or the clock is the provenance of its result. VALUES rule: a macro (with the {ident} captures of its format string), a constructor, an alternative method (unwrap_or and kin), a function from outside the tree, and the selector of a match or an if are transformations of their arguments; a literal is inert beside a real origin and only speaks alone. DECISION rule: an in-tree helper is inlined with its arguments, and a body that branches (if, match) is a service decision voting covex-derived.',
    'Structural origins: an HTTP extractor binding (user-supplied); a parameter typed as the rpc client (chain-derived); an attestor remote call or a *_BASE read (resolver-attested); a literal, a SQL literal, a constant, a store or configuration lookup, the clock, a decision, an out-of-tree generator, a schema default, a migration data fix, or a hand-run operator script including a bulk load of the service\'s own exported store (covex-derived); an operator script that fetches over the wire before writing (resolver-attested).',
    'A value with no structural origin is marked fallback: user-supplied inside an HTTP handler, otherwise the least trusted marker present in the writing module.',
    'address_columns is a naming-pattern derivation (a column whose ident ends in addr or its long form); it marks which tables a wallet identifier can be looked up in, not what that wallet is entitled to see.',
    'Test-only code (every #[cfg(test)] item and every module main.rs declares under #[cfg(test)]) is excluded from the writer scan.',
  ],
  tables,
  attestors: ATTESTORS.map((a) => ({ ...a, is_name_resolver: a.env_var === NAME_RESOLVER_ENV })),
  name_resolver: {
    env_var: NAME_RESOLVER_ENV,
    module: NAME_RESOLVER.module,
    default_base: NAME_RESOLVER.default_base,
    timeout_secs: NAME_RESOLVER.timeout_secs,
    cache_ttl_secs: NAME_RESOLVER.cache_ttl_secs,
    network_fns: NAME_RESOLVER.network_fns,
    writes_any_table: WRITERS.some((w) => w.file.rel === NAME_RESOLVER.module),
    rule: 'Every field below is third-party input that crossed the wire. It gets the same escaping as a user-typed string and is labelled as resolver-attested, never as verified by this service.',
  },
  resolver_fields,
  summary: {
    table_count: tables.length,
    column_count: columnCount,
    backend_writer_count: WRITERS.length,
    operator_script_write_count: SCRIPT_WRITES.length,
    routed_handler_count: ROUTED.size,
    static_stores: [...STATIC_STORES].sort(),
    by_provenance: summary.by_provenance,
    user_supplied_columns: summary.user_supplied.sort(),
    resolver_attested_columns: summary.resolver_attested.sort(),
    chain_derived_columns: summary.chain_derived.sort(),
    columns_with_fallback_resolution: summary.fallback_resolutions.sort(),
    columns_with_no_live_writer: summary.unwritten.sort(),
    unreachable_writers: [...new Set(summary.unreachable_writers)].sort(),
    writers_with_arity_mismatch: [...new Set(summary.writer_arity_mismatches)].sort(),
  },
};

try {
  mkdirSync(path.dirname(OUT), { recursive: true });
  writeFileSync(OUT, JSON.stringify(inventory, null, 2) + '\n', 'utf8');
} catch (e) {
  die(2, `CANNOT VERIFY: the inventory could not be written to ${OUT}: ${e.message}`);
}
console.log(`OK: profile field inventory generated: ${path.relative(ROOT, OUT).split(path.sep).join('/')} (${tables.length} tables, ${columnCount} columns, ${WRITERS.length} backend writers, ${SCRIPT_WRITES.length} operator-script writes, ${ATTESTORS.length} attestors, ${resolver_fields.length} resolver fields; user-supplied ${summary.by_provenance['user-supplied']}, resolver-attested ${summary.by_provenance['resolver-attested']}, chain-derived ${summary.by_provenance['chain-derived']}, covex-derived ${summary.by_provenance['covex-derived']})`);
