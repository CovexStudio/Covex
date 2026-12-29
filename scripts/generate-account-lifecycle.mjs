#!/usr/bin/env node
// generate-account-lifecycle.mjs - phase 0 of the account-and-money track: THE TRUTH TABLE.
//
// Emits docs/accounts/account-lifecycle.json and docs/accounts/account-lifecycle.md: one
// generated statement of every state a wallet-address account can be in, every transition
// that moves it, what triggers each transition, which table columns each one writes, and
// what the API and the UI say in each state.
//
// ZERO HAND-WRITTEN ROWS, AND THE ANCHORS ARE DECLARED. This script contains no state name,
// no client state constant, no transition name, no column name, and no name of a function
// whose body or rule it prints. What it does contain, and calls anchors, is the list of
// places it looks. The complete list, also emitted into the output as `scan_anchors`:
//   - the file paths below;
//   - the name of the status enum;
//   - the two tables that decide entitlement, VERIFIED at every run against the tables the
//     status derivation actually reads (a disagreement is exit 1, not a smaller table);
//   - the side tables it scans;
//   - the name of the verifier function whose refusal body it prints.
// Everything else is derived by shape: the wire function, the entitlement function, the
// client's recognised-state array, the validity constant, the copy component's own heading
// and line identifiers, and every function name in every section.
//
// Sources:
//   backend/migrations/*.sql        the tables, columns, defaults, indexes, later ALTERs and
//                                   the data writes later migrations run against them
//   backend/src/**/*.rs             the enum, the routes, every SQL write and read, the
//                                   composition graph, the credit paths, the test pins
//   frontend/src/lib/paidStatus.js  the client state vocabulary, read rule, entitlement rule
//   frontend/src/components/TierStatusNotice.jsx      the copy per state
//   frontend/src/components/PendingPaymentNotice.jsx  the copy while a payment is pending
//   frontend/src/**                 every other surface that renders from the status body,
//                                   and the tests that pin each state
//
// Refusal discipline (the check rule):
//   exit 2  a scan source is missing, a scan came back empty, or a shape this generator
//           cannot parse reached one of its tables - CANNOT VERIFY, never a smaller table;
//   exit 1  a cross-check between scans failed - RED, not smaller.
//
// Determinism: no timestamps, no commit stamps, sources normalized to LF, every list in
// source order or sorted with a plain code-point comparator. Regenerating on an identical
// tree is byte-identical; that is what the drift gate compares.
//
// Usage: node scripts/generate-account-lifecycle.mjs [--root <repo-root>]
//            [--out-json <file>] [--out-md <file>]
import { readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync } from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
const KNOWN_FLAGS = ['--root', '--out-json', '--out-md'];
// A flag whose value is missing must not fall back to the committed output path: that would
// aim a scratch regeneration at the real table. An unknown flag must not be ignored either.
for (let i = 0; i < args.length; i += 2) {
  if (!KNOWN_FLAGS.includes(args[i])) { console.error(`CANNOT VERIFY: unknown argument ${args[i]}`); process.exit(2); }
  if (!args[i + 1]) { console.error(`CANNOT VERIFY: ${args[i]} needs a value`); process.exit(2); }
}
const argOf = (flag, dflt) => {
  const i = args.indexOf(flag);
  return i >= 0 ? args[i + 1] : dflt;
};
const ROOT = path.resolve(argOf('--root', '.'));
const OUT_JSON = argOf('--out-json', path.join(ROOT, 'docs', 'accounts', 'account-lifecycle.json'));
const OUT_MD = argOf('--out-md', path.join(ROOT, 'docs', 'accounts', 'account-lifecycle.md'));

const die = (code, msg) => { console.error(msg); process.exit(code); };
const SOURCES = [];
const note = (rel) => { if (!SOURCES.includes(rel)) SOURCES.push(rel); };
const read = (rel) => {
  const p = path.join(ROOT, rel);
  if (!existsSync(p)) die(2, `CANNOT VERIFY: scan source missing: ${rel}`);
  note(rel);
  return readFileSync(p, 'utf8').replace(/\r\n/g, '\n');
};
const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const sorted = (arr) => [...arr].sort(cmp);
const rel = (p) => path.relative(ROOT, p).replace(/\\/g, '/');

// ---- the anchors, and nothing else ----------------------------------------------------------
const MIGRATIONS = 'backend/migrations';
const SCHEMA = `${MIGRATIONS}/0001_schema.sql`;
const BACKEND = 'backend/src';
const DB = `${BACKEND}/db.rs`;
const MAIN = `${BACKEND}/main.rs`;
const VERIFIER = `${BACKEND}/payment_verifier.rs`;
const RESOLVER = `${BACKEND}/payer_resolver.rs`;
const FRONTEND = 'frontend/src';
const CLIENT = `${FRONTEND}/lib/paidStatus.js`;
const NOTICE = `${FRONTEND}/components/TierStatusNotice.jsx`;
const PENDING = `${FRONTEND}/components/PendingPaymentNotice.jsx`;
const ENUM = 'PaidTierStatus';
const REFUSAL_FN = 'classify_tier_upgrade';
const STATE_TABLES = ['accounts', 'payments'];
const SIDE_TABLES = ['events', 'auth_tokens', 'visibilities'];
const ANCHOR_TABLES = [...STATE_TABLES, ...SIDE_TABLES];
const ANCHOR_VALUES = sorted(new Set([ENUM, REFUSAL_FN, ...ANCHOR_TABLES]));
// The gate that protects this output, and the runner that must invoke it. Both are checked
// rather than asserted: the document says what it found, not what it hopes.
const DRIFT_GATE = 'scripts/check-account-lifecycle-drift.sh';
const LOCAL_GATE = 'scripts/ci-local.sh';
// How a sentence is matched across surfaces. Stated in the output beside the result, because
// a threshold that decides what counts as a repeat belongs in front of the reader.
const RUN_MIN = 40;
const RUN_SHOW = 160;

// ---- source helpers -------------------------------------------------------------------------
function lineIndex(src) {
  const starts = [0];
  for (let i = 0; i < src.length; i++) if (src[i] === '\n') starts.push(i + 1);
  return (idx) => {
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid] <= idx) lo = mid; else hi = mid - 1;
    }
    return lo + 1;
  };
}

/** Blank every comment and every string BODY to spaces (offsets preserved) and return the
 *  string literals found, so structure can be regexed on the mask and content sliced from
 *  the original. */
function maskSource(src, lang) {
  const out = src.split('');
  const strings = [];
  const blank = (a, b) => { for (let k = a; k < b; k++) if (out[k] !== '\n') out[k] = ' '; };
  let i = 0;
  const n = src.length;
  while (i < n) {
    const c = src[i];
    const d = src[i + 1];
    if (c === '/' && d === '/') {
      let e = src.indexOf('\n', i);
      if (e < 0) e = n;
      blank(i, e);
      i = e;
      continue;
    }
    if (c === '/' && d === '*') {
      let e = src.indexOf('*/', i + 2);
      e = e < 0 ? n : e + 2;
      blank(i, e);
      i = e;
      continue;
    }
    if (lang === 'rust' && c === 'r' && (d === '"' || d === '#') && !/[A-Za-z0-9_]/.test(src[i - 1] || '')) {
      let j = i + 1;
      let hashes = 0;
      while (src[j] === '#') { hashes++; j++; }
      if (src[j] === '"') {
        const close = '"' + '#'.repeat(hashes);
        const e = src.indexOf(close, j + 1);
        if (e >= 0) {
          strings.push({ text: src.slice(j + 1, e), start: i, end: e + close.length });
          blank(j + 1, e);
          i = e + close.length;
          continue;
        }
      }
    }
    if (c === '"' || (lang === 'js' && (c === "'" || c === '`'))) {
      if (lang === 'rust' && /[A-Za-z0-9_]/.test(src[i - 1] || '') && src[i - 1] !== 'b') { i++; continue; }
      const quote = c;
      let j = i + 1;
      let text = '';
      while (j < n) {
        const ch = src[j];
        if (ch === '\\') {
          const nx = src[j + 1];
          if (nx === '\n') {
            j += 2;
            while (j < n && (src[j] === ' ' || src[j] === '\t')) j++;
            text += ' ';
            continue;
          }
          text += { n: '\n', t: '\t' }[nx] ?? nx;
          j += 2;
          continue;
        }
        if (ch === quote) break;
        text += ch;
        j++;
      }
      strings.push({ text, start: i, end: j + 1 });
      blank(i + 1, j);
      i = j + 1;
      continue;
    }
    if (lang === 'rust' && c === "'") {
      if (d === '\\') {
        const e = src.indexOf("'", i + 2);
        i = e < 0 ? i + 1 : e + 1;
        continue;
      }
      if (src[i + 2] === "'") { i += 3; continue; }
      i++;
      continue;
    }
    i++;
  }
  return { masked: out.join(''), strings };
}

function matchBrace(masked, open, pair = '{}') {
  const [o, c] = pair;
  let depth = 0;
  for (let i = open; i < masked.length; i++) {
    if (masked[i] === o) depth++;
    else if (masked[i] === c) {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function fnSpans(masked) {
  const spans = [];
  for (const m of masked.matchAll(/\b(?:fn|function)\s+([A-Za-z_][A-Za-z0-9_]*)\s*[<(]/g)) {
    const bodyOpen = masked.indexOf('{', m.index);
    const semi = masked.indexOf(';', m.index);
    if (bodyOpen < 0 || (semi >= 0 && semi < bodyOpen)) continue;
    const close = matchBrace(masked, bodyOpen);
    if (close < 0) continue;
    spans.push({ name: m[1], at: m.index, bodyOpen, bodyClose: close });
  }
  return spans;
}
const enclosingFn = (spans, idx) => {
  let best = null;
  for (const s of spans) {
    if (idx > s.at && idx < s.bodyClose && (!best || s.at > best.at)) best = s;
  }
  return best;
};

function testRegions(masked) {
  const regions = [];
  for (const m of masked.matchAll(/#\[cfg\(test\)\]\s*(?:#\[[^\]]*\]\s*)*(?:pub\s+)?mod\s+\w+\s*\{/g)) {
    const open = m.index + m[0].length - 1;
    const close = matchBrace(masked, open);
    if (close > 0) regions.push([open, close]);
  }
  return regions;
}
const inRegions = (regions, idx) => regions.some(([a, b]) => idx > a && idx < b);
function hasTestAttr(masked, fnAt) {
  const from = Math.max(0, masked.lastIndexOf('}', fnAt), masked.lastIndexOf(';', fnAt));
  return /#\[(?:tokio::|sqlx::)?test\b/.test(masked.slice(from, fnAt));
}

function stripComments(text, lang) {
  const { masked } = maskSource(text, lang);
  let out = '';
  for (let i = 0; i < text.length; i++) {
    if ((text[i] === '/' && (text[i + 1] === '/' || text[i + 1] === '*')) && masked[i] === ' ') {
      while (i < text.length && masked[i] === ' ' && text[i] !== '\n') i++;
      i--;
      continue;
    }
    out += text[i];
  }
  return out
    .split('\n')
    .map((l) => l.replace(/\s+$/, ''))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/^\n+|\n+$/g, '');
}
const ws = (s) => s.replace(/\s+/g, ' ').trim();
const sqlNorm = (s) => ws(s.split('\n').map((l) => l.replace(/--.*$/, '')).join('\n'));
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Whitespace-collapsed copy of a text plus a map back to original offsets. */
function collapse(src) {
  let out = '';
  const map = [];
  let inWs = false;
  for (let i = 0; i < src.length; i++) {
    if (/\s/.test(src[i])) {
      if (!inWs) { out += ' '; map.push(i); inWs = true; }
      continue;
    }
    inWs = false;
    out += src[i];
    map.push(i);
  }
  return { text: out, map };
}

// ---- 1. schema, later ALTERs, and later data writes -------------------------------------------
const schemaSrc = read(SCHEMA);
const TABLE_LEVEL = /^(PRIMARY|UNIQUE|CONSTRAINT|FOREIGN|CHECK|EXCLUDE)\b/i;
const tables = {};
const migrationChecks = new Set();
for (const m of schemaSrc.matchAll(/CREATE TABLE IF NOT EXISTS app\.(\w+)\s*\(([\s\S]*?)\n\);/g)) {
  const cols = [];
  for (const raw of m[2].split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('--')) continue;
    const comment = (line.match(/--\s*(.*)$/) || [])[1] || null;
    const code = line.replace(/--.*$/, '').replace(/,\s*$/, '').trim();
    if (TABLE_LEVEL.test(code)) continue;
    const cm = code.match(/^(\w+)\s+(.*)$/);
    if (!cm) continue;
    const def = cm[2];
    const dm = def.match(/\bDEFAULT\s+(.+)$/);
    cols.push({ name: cm[1], definition: def, nullable: !/\bNOT NULL\b|\bPRIMARY KEY\b/.test(def), default: dm ? dm[1].trim() : null, comment });
  }
  tables[m[1]] = { columns: cols, indexes: [], altered_by: [], data_writes: [] };
}
for (const m of schemaSrc.matchAll(/CREATE INDEX IF NOT EXISTS (\w+)\s+ON app\.(\w+)\(([^)]*)\);/g)) {
  if (tables[m[2]]) tables[m[2]].indexes.push({ name: m[1], on: ws(m[3]) });
}
const migDir = path.join(ROOT, MIGRATIONS);
const migrationFiles = readdirSync(migDir).filter((f) => /\.sql$/.test(f) && f !== path.basename(SCHEMA)).sort(cmp);
// These additive changes must remain readable by the previous binary.
// Scan them after ordinary SQLx migrations, in backend startup order.
migrationFiles.push(...readdirSync(path.join(migDir, 'rolling'))
  .filter((f) => /\.sql$/.test(f)).sort().map((f) => `rolling/${f}`));
const WRITE_VERB = /\b(INSERT INTO|UPDATE|DELETE FROM|MERGE INTO)\s+(?:app\.)?(\w+)/gi;
for (const f of migrationFiles) {
  const r = `${MIGRATIONS}/${f}`;
  const src = read(r).split('\n').map((l) => l.replace(/--.*$/, '')).join('\n');
  for (const m of src.matchAll(/\bALTER\s+TABLE\s+(?:app\.)?(\w+)\s+([\s\S]*?);/gi)) {
    const t = m[1].toLowerCase();
    if (!ANCHOR_TABLES.includes(t)) continue;
    const body = ws(m[2]);
    // Do not mistake a second ALTER action for part of a column or CHECK.
    // Hide quoted text before counting parentheses and top-level commas.
    const shape = body.replace(/'(?:''|[^'])*'|"(?:""|[^"])*"/g, '?');
    if (/['"]/.test(shape) || splitTopEarly(shape).length !== 1 || /,$/.test(shape)) {
      die(2, `CANNOT VERIFY: ${r} carries a malformed or multi-action ALTER TABLE on ${t}`);
    }
    let am;
    if ((am = body.match(/^ADD COLUMN(?: IF NOT EXISTS)?\s+(\w+)\s+(.*)$/i))) {
      const def = am[2];
      const dm = def.match(/\bDEFAULT\s+(.+)$/);
      tables[t].columns.push({ name: am[1], definition: def, nullable: !/\bNOT NULL\b/.test(def), default: dm ? dm[1].trim() : null, comment: null });
    } else if ((am = body.match(/^DROP COLUMN(?: IF EXISTS)?\s+(\w+)$/i))) {
      tables[t].columns = tables[t].columns.filter((c) => c.name !== am[1]);
    } else if ((am = body.match(/^ALTER COLUMN\s+(\w+)\s+SET DEFAULT\s+(.+)$/i))) {
      const col = tables[t].columns.find((c) => c.name === am[1]);
      if (!col) die(2, `CANNOT VERIFY: ${r} sets a default on ${t}.${am[1]}, which is not a column`);
      col.default = am[2].trim();
    } else if ((am = shape.match(/^ADD CONSTRAINT ([a-z_][a-z0-9_]*) CHECK\s*\((.+)\)(?: NOT VALID)?$/i))) {
      const key = t + '.' + am[1].toLowerCase();
      if (!am[2].trim() || balanced(shape, shape.indexOf('(')) !== shape.lastIndexOf(')') || migrationChecks.has(key)) {
        die(2, `CANNOT VERIFY: ${r} has a malformed or duplicate CHECK on ${key}`);
      }
      migrationChecks.add(key);
    } else if ((am = shape.match(/^VALIDATE CONSTRAINT ([a-z_][a-z0-9_]*)$/i))) {
      const key = t + '.' + am[1].toLowerCase();
      if (!migrationChecks.has(key)) die(2, `CANNOT VERIFY: ${r} validates unknown CHECK ${key}`);
    } else {
      die(2, `CANNOT VERIFY: ${r} alters ${t} in a shape this generator does not apply: ${body}`);
    }
    tables[t].altered_by.push({ migration: r, statement: body });
  }
  // A migration that WRITES ROWS in one of these tables is a production writer too, whether
  // it stands alone or sits inside a DO block. Missing one would leave the column audit
  // saying nothing writes a column that a migration rewrites at every boot.
  for (const m of src.matchAll(WRITE_VERB)) {
    const t = m[2];
    if (!ANCHOR_TABLES.includes(t)) continue;
    const end = src.indexOf(';', m.index);
    const stmt = sqlNorm(src.slice(m.index, end < 0 ? undefined : end));
    const setList = (stmt.match(/\bSET\s+([\s\S]*?)(?:\s+WHERE\b|$)/i) || [])[1];
    const columns = setList ? splitTopEarly(setList).map((a) => a.split('=')[0].trim()).filter((c) => /^\w+$/.test(c)) : [];
    tables[t].data_writes.push({ migration: r, verb: m[1].toUpperCase(), columns, statement: stmt });
  }
}
function splitTopEarly(list) {
  const out = [];
  let depth = 0;
  let cur = '';
  for (const ch of list) {
    if (ch === '(') depth++;
    if (ch === ')') depth--;
    if (ch === ',' && depth === 0) { out.push(cur.trim()); cur = ''; continue; }
    cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}
for (const t of ANCHOR_TABLES) {
  if (!tables[t]) die(2, `CANNOT VERIFY: table ${t} not found in ${SCHEMA}`);
  if (tables[t].columns.length === 0) die(2, `CANNOT VERIFY: table ${t} parsed with zero columns`);
}

// ---- 2. backend sources, scanned recursively --------------------------------------------------
const backendDir = path.join(ROOT, BACKEND);
if (!existsSync(backendDir)) die(2, `CANNOT VERIFY: ${BACKEND} missing`);
const rustFiles = [];
{
  const walk = (d) => {
    for (const e of readdirSync(d, { withFileTypes: true }).sort((a, b) => cmp(a.name, b.name))) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith('.rs')) rustFiles.push(rel(p));
    }
  };
  walk(backendDir);
}
if (rustFiles.length === 0) die(2, `CANNOT VERIFY: no Rust sources under ${BACKEND}`);
const rust = {};
for (const r of rustFiles) {
  const src = read(r);
  const { masked, strings } = maskSource(src, 'rust');
  rust[r] = { src, masked, strings, spans: fnSpans(masked), tests: testRegions(masked), line: lineIndex(src) };
}
const testOnlyFiles = new Set();
for (const m of rust[MAIN].src.matchAll(/#\[cfg\(test\)\]\s*(?:#\[path\s*=\s*"([^"]+)"\]\s*)?mod\s+(\w+)\s*;/g)) {
  testOnlyFiles.add(`${BACKEND}/${m[1] || `${m[2]}.rs`}`);
}
const isTestPos = (r, idx) => {
  if (testOnlyFiles.has(r)) return true;
  const f = rust[r];
  if (inRegions(f.tests, idx)) return true;
  const fn = enclosingFn(f.spans, idx);
  return !!(fn && hasTestAttr(f.masked, fn.at));
};
const bodyOf = (r, span) => stripComments(rust[r].src.slice(span.bodyOpen + 1, span.bodyClose), 'rust');
const bodyMasked = (r, span) => rust[r].masked.slice(span.bodyOpen, span.bodyClose);
const findFn = (r, name) => rust[r].spans.find((s) => s.name === name && !isTestPos(r, s.at)) || null;
const prodFns = (r) => rust[r].spans.filter((s) => !isTestPos(r, s.at));

// Registered routes, including every method of a chained registration, so a handler can be
// labelled by the route that reaches it instead of by a typed name.
const routes = [];
for (const r of rustFiles) {
  const f = rust[r];
  for (const m of f.masked.matchAll(/\.route\(\s*"\s*"\s*,/g)) {
    const lit = f.strings.find((s) => s.start >= m.index && s.start < m.index + m[0].length);
    if (!lit) continue;
    const open = f.masked.indexOf('(', m.index);
    const close = matchBrace(f.masked, open, '()');
    const chain = f.masked.slice(open, close < 0 ? open : close);
    for (const h of chain.matchAll(/\b(get|post|put|delete|patch)\(\s*([A-Za-z_][A-Za-z0-9_:]*)\s*\)/g)) {
      routes.push({ path: lit.text, method: h[1].toUpperCase(), handler: h[2].split('::').pop(), file: r, line: f.line(m.index) });
    }
  }
}
if (routes.length === 0) die(2, `CANNOT VERIFY: zero routes scanned in ${BACKEND}`);
// Non-vacuity: every handler mentioned in a route registration must have been captured.
for (const r of rustFiles) {
  const f = rust[r];
  for (const m of f.masked.matchAll(/\.route\(\s*"\s*"\s*,([\s\S]*?)\)\s*(?:\.route|;|\n\s*\.)/g)) {
    for (const h of m[1].matchAll(/\b(?:get|post|put|delete|patch)\(\s*([A-Za-z_][A-Za-z0-9_:]*)\s*\)/g)) {
      const name = h[1].split('::').pop();
      if (!routes.some((x) => x.handler === name)) die(2, `CANNOT VERIFY: ${r} registers handler ${name} in a route shape this generator did not capture`);
    }
  }
}
const routeOf = (fnName) => sorted(new Set(routes.filter((r) => r.handler === fnName).map((r) => `${r.method} ${r.path}`)));

// ---- 3. the status enum -----------------------------------------------------------------------
const dbm = rust[DB].masked;
const enumHead = dbm.match(new RegExp(`\\benum\\s+${ENUM}\\s*\\{`));
if (!enumHead) die(2, `CANNOT VERIFY: enum ${ENUM} not found in ${DB}`);
const enumOpen = enumHead.index + enumHead[0].length - 1;
const enumClose = matchBrace(dbm, enumOpen);
const enumBody = stripComments(rust[DB].src.slice(enumOpen + 1, enumClose), 'rust');
const variants = [];
for (const m of enumBody.matchAll(/(\w+)\s*(?:\{([^}]*)\})?\s*,/g)) {
  const fields = m[2]
    ? m[2].split(',').map((f) => f.trim()).filter(Boolean).map((f) => {
      const [name, type] = f.split(':').map((x) => x.trim());
      return { name, type };
    })
    : [];
  variants.push({ name: m[1], fields });
}
if (variants.length === 0) die(2, `CANNOT VERIFY: enum ${ENUM} parsed with zero variants`);
const enumLine = rust[DB].line(enumHead.index);

// ---- 4. the wire body per state, and every other match on the enum ----------------------------
const mainF = rust[MAIN];
const enumRef = new RegExp(`${ENUM}::(\\w+)`, 'g');
const jsonBodies = (span) => {
  const out = [];
  const region = mainF.masked.slice(span.bodyOpen, span.bodyClose);
  for (const m of region.matchAll(/json!\s*\(\s*\{/g)) {
    const open = span.bodyOpen + m.index + m[0].length - 1;
    const close = matchBrace(mainF.masked, open);
    const body = stripComments(mainF.src.slice(open + 1, close), 'rust');
    const entries = [];
    for (const line of body.split('\n')) {
      const em = line.match(/^\s*"([^"]+)"\s*:\s*(.+?),?\s*$/);
      if (em) entries.push([em[1], em[2].trim()]);
    }
    out.push({ open, close, entries: Object.fromEntries(entries) });
  }
  return out;
};
const enumMatchFns = prodFns(MAIN)
  .map((s) => ({ span: s, arms: [...bodyMasked(MAIN, s).matchAll(enumRef)].map((m) => ({ variant: m[1], at: s.bodyOpen + m.index })) }))
  .filter((x) => x.arms.length > 0);
if (enumMatchFns.length === 0) die(2, `CANNOT VERIFY: no production fn in ${MAIN} matches on ${ENUM}`);
const armsWithBodies = (x) => {
  const bodies = jsonBodies(x.span);
  const out = [];
  for (const a of x.arms) {
    const body = bodies.find((b) => b.open > a.at);
    if (!body || Object.keys(body.entries).length === 0) return null;
    out.push({ variant: a.variant, fn: x.span.name, line: mainF.line(a.at), body: body.entries });
  }
  return out;
};
const literalKeysOf = (arms) => {
  const keySets = arms.map((a) => Object.keys(a.body));
  const common = keySets[0].filter((k) => keySets.every((ks) => ks.includes(k)));
  return common.filter((k) => arms.every((a) => /^"[^"]*"$/.test(a.body[k])));
};
const wireCandidates = enumMatchFns
  .map((x) => ({ ...x, armsWithBodies: armsWithBodies(x) }))
  .filter((x) => x.armsWithBodies && literalKeysOf(x.armsWithBodies).length === 1)
  .sort((a, b) => Number(/->\s*serde_json::Value/.test(mainF.masked.slice(b.span.at, b.span.bodyOpen))) - Number(/->\s*serde_json::Value/.test(mainF.masked.slice(a.span.at, a.span.bodyOpen))) || b.arms.length - a.arms.length || cmp(a.span.name, b.span.name));
// Exactly one, never a preference among several: every other derivation here refuses on
// ambiguity, and a silently chosen wire function would decide the whole state table.
if (wireCandidates.length !== 1) die(2, `CANNOT VERIFY: expected exactly one fn in ${MAIN} building one json body per ${ENUM} arm with a single literal state key, found ${wireCandidates.length} (${wireCandidates.map((x) => x.span.name).join(', ')})`);
const wire = wireCandidates[0];
const wireArms = wire.armsWithBodies;
const STATE_KEY = literalKeysOf(wireArms)[0];
for (const a of wireArms) a.state = a.body[STATE_KEY].slice(1, -1);
for (const v of variants) {
  const n = wireArms.filter((a) => a.variant === v.name).length;
  if (n !== 1) die(1, `LIFECYCLE RED: enum variant ${v.name} has ${n} wire arm(s) in ${wire.span.name}, expected 1`);
}
// Any other production json body of the SAME SHAPE (every key the enum arms share) that
// carries the state key as a literal is a wire state too: the outage body lives outside the
// enum on purpose. Shape, not name.
const enumStates = new Set(wireArms.map((a) => a.state));
const wireShape = Object.keys(wireArms[0].body).filter((k) => wireArms.every((a) => k in a.body));
for (const s of prodFns(MAIN)) {
  if (s.name === wire.span.name) continue;
  for (const b of jsonBodies(s)) {
    const v = b.entries[STATE_KEY];
    if (!wireShape.every((k) => k in b.entries)) continue;
    if (v && /^"[^"]*"$/.test(v) && !enumStates.has(v.slice(1, -1))) {
      const state = v.slice(1, -1);
      if (!wireArms.some((a) => a.state === state)) wireArms.push({ variant: null, fn: s.name, line: mainF.line(b.open), state, body: b.entries });
    }
  }
}
const stateKeys = new Set([STATE_KEY]);
for (const x of enumMatchFns) for (const b of jsonBodies(x.span)) for (const k of Object.keys(b.entries)) if (k.endsWith(`_${STATE_KEY}`)) stateKeys.add(k);

const matchSites = [];
for (const x of enumMatchFns) {
  if (x.span.name === wire.span.name) continue;
  const region = mainF.masked.slice(x.span.bodyOpen, x.span.bodyClose);
  const arms = [];
  const armFrom = (at) => {
    const arrow = mainF.masked.indexOf('=>', at);
    let k = arrow + 2;
    while (/\s/.test(mainF.masked[k])) k++;
    let end;
    if (mainF.masked[k] === '{') end = matchBrace(mainF.masked, k) + 1;
    else {
      let depth = 0;
      end = k;
      for (; end < mainF.masked.length; end++) {
        const ch = mainF.masked[end];
        if ('([{'.includes(ch)) depth++;
        else if (')]}'.includes(ch)) { if (depth === 0) break; depth--; }
        else if (ch === ',' && depth === 0) break;
      }
    }
    const patStart = mainF.src.lastIndexOf('\n', at) + 1;
    const text = ws(stripComments(mainF.src.slice(patStart, end), 'rust'));
    const lits = [...text.matchAll(/"([^"]*)"/g)].map((m) => m[1]);
    const state = lits.find((l) => wireArms.some((a) => a.state === l)) || null;
    return { line: mainF.line(at), text, state };
  };
  for (const a of x.arms) arms.push({ variant: a.variant, ...armFrom(a.at) });
  for (const m of region.matchAll(/\bErr\s*\([^)]*\)\s*=>/g)) {
    const at = x.span.bodyOpen + m.index;
    const arm = armFrom(at);
    if (arm.state) arms.push({ variant: null, ...arm });
  }
  matchSites.push({ fn: x.span.name, file: MAIN, line: mainF.line(x.span.at), routes: routeOf(x.span.name), arms });
}
for (const site of matchSites) {
  for (const v of variants) {
    if (!site.arms.some((a) => a.variant === v.name)) die(1, `LIFECYCLE RED: ${site.fn} matches on ${ENUM} but has no arm for ${v.name}`);
  }
}

// ---- 5. the client vocabulary, derived by shape ------------------------------------------------
const clientSrc = read(CLIENT);
const clientMask = maskSource(clientSrc, 'js');
const clientSpans = fnSpans(clientMask.masked);
const clientLine = lineIndex(clientSrc);
const exportedStrings = [];
for (const m of clientSrc.matchAll(/export const (\w+) = '([^']+)';/g)) exportedStrings.push({ name: m[1], value: m[2] });
if (exportedStrings.length === 0) die(2, `CANNOT VERIFY: no exported string constants in ${CLIENT}`);
// The recognised-state array: the array literal whose every element is one of those exported
// constants. Derived, so the client may rename it freely.
let statesArray = null;
for (const m of clientMask.masked.matchAll(/\bconst (\w+) = \[([^\]]*)\]/g)) {
  const items = m[2].split(',').map((s) => s.trim()).filter(Boolean);
  if (items.length && items.every((i) => exportedStrings.some((c) => c.name === i))) {
    statesArray = { name: m[1], line: clientLine(m.index), members: items };
    break;
  }
}
if (!statesArray) die(2, `CANNOT VERIFY: no array in ${CLIENT} lists exactly the exported state constants, so the recognised-state set cannot be derived`);
const recognised = new Set(statesArray.members);
const noticeSrc = read(NOTICE);
const noticeMask = maskSource(noticeSrc, 'js');
const noticeMasked = noticeMask.masked;
const noticeSpans = fnSpans(noticeMasked);
const noticeLine = lineIndex(noticeSrc);
// The branch discriminator: whatever the copy component compares against those constants.
const discCounts = new Map();
for (const m of noticeMasked.matchAll(/([A-Za-z_$][\w$.]*)\s*===\s*([A-Z][A-Z0-9_]+)/g)) {
  if (exportedStrings.some((c) => c.name === m[2])) discCounts.set(m[1], (discCounts.get(m[1]) || 0) + 1);
}
if (discCounts.size !== 1) die(2, `CANNOT VERIFY: expected exactly one expression in ${NOTICE} compared against the client state constants, found ${discCounts.size} (${[...discCounts.keys()].join(', ')})`);
const DISC = [...discCounts.keys()][0];
const DISC_RE = new RegExp(`${esc(DISC)}\\s*===\\s*([A-Z][A-Z0-9_]+|'[^']+')\\)`, 'g');
const comparedNames = new Set();
const comparedLiterals = new Set();
for (const m of noticeSrc.matchAll(DISC_RE)) {
  if (m[1].startsWith("'")) comparedLiterals.add(m[1].slice(1, -1)); else comparedNames.add(m[1]);
}
const clientConsts = exportedStrings
  .filter((c) => recognised.has(c.name) || comparedNames.has(c.name) || comparedLiterals.has(c.value))
  .map((c) => ({ ...c, backend_recognised: recognised.has(c.name) }));
if (clientConsts.length === 0) die(2, `CANNOT VERIFY: no client state constants resolved from ${CLIENT}`);
// The read rule and the function that holds it: the statement inside a function that consults
// the recognised-state array.
let readRule = null;
let readFn = null;
for (const m of clientMask.masked.matchAll(new RegExp(`\\b${statesArray.name}\\b`, 'g'))) {
  const fn = enclosingFn(clientSpans, m.index);
  if (!fn) continue;
  const from = clientSrc.lastIndexOf('\n', m.index) + 1;
  const to = clientSrc.indexOf(';', m.index);
  readRule = ws(clientSrc.slice(from, to < 0 ? undefined : to + 1));
  readFn = fn;
  break;
}
if (!readRule || !readFn) die(2, `CANNOT VERIFY: nothing inside a function in ${CLIENT} consults ${statesArray.name}, so the read rule cannot be derived`);
// The entitlement rule: the exported function, other than the reader, that calls the reader
// and decides on one of the state constants.
const entitlementFns = clientSpans.filter((s) => {
  if (s.name === readFn.name) return false;
  if (!new RegExp(`export\\s+function\\s+${s.name}\\b`).test(clientSrc.slice(Math.max(0, s.at - 20), s.at + s.name.length + 12))) return false;
  const body = clientMask.masked.slice(s.bodyOpen, s.bodyClose);
  // The header also reads the state but returns display metadata. The
  // entitlement decision returns a scalar selected by the state comparison.
  const decision = body.match(/\breturn\s+([^;{}]+?)\?\s*[\w$]+\.[\w$]+\s*:/);
  return !!decision && new RegExp(`\\b${readFn.name}\\s*\\(`).test(body)
    && clientConsts.some((c) => new RegExp(`\\b${c.name}\\b`).test(decision[1]));
});
if (entitlementFns.length !== 1) die(2, `CANNOT VERIFY: expected exactly one exported function in ${CLIENT} that calls ${readFn.name} and selects a value by a state constant, found ${entitlementFns.length}`);
const entitlementFn = entitlementFns[0];
const entitlementRule = ws(stripComments(clientSrc.slice(entitlementFn.bodyOpen + 1, entitlementFn.bodyClose), 'js'));
const wireStates = sorted(wireArms.map((a) => a.state));
const clientRecognised = sorted(clientConsts.filter((c) => c.backend_recognised).map((c) => c.value));
if (JSON.stringify(wireStates) !== JSON.stringify(clientRecognised)) {
  die(1, `LIFECYCLE RED: wire states [${wireStates}] and client-recognised states [${clientRecognised}] differ`);
}

// ---- 6. the copy per state, with the component's own identifiers derived ----------------------
// The rendered block, and from it the two identifiers the copy is assembled into.
const noticeReturn = noticeMasked.match(/return\s*\(\s*</);
if (!noticeReturn) die(2, `CANNOT VERIFY: no rendered block found in ${NOTICE}`);
const noticeJsxOpen = noticeMasked.indexOf('(', noticeReturn.index);
const noticeJsxClose = matchBrace(noticeMasked, noticeJsxOpen, '()');
const noticeJsx = noticeMasked.slice(noticeJsxOpen, noticeJsxClose);
const linesVar = (noticeJsx.match(/\{\s*([A-Za-z_$][\w$]*)\s*\.map\(/) || [null, null])[1];
if (!linesVar) die(2, `CANNOT VERIFY: the rendered block of ${NOTICE} maps no array, so the copy-line identifier cannot be derived`);
const letVars = new Set([...noticeMasked.matchAll(/\blet\s+([A-Za-z_$][\w$]*)/g)].map((m) => m[1]));
const headingVar = [...noticeJsx.matchAll(/\{\s*([A-Za-z_$][\w$]*)\s*\}/g)].map((m) => m[1]).find((v) => letVars.has(v));
if (!headingVar) die(2, `CANNOT VERIFY: the rendered block of ${NOTICE} renders no reassignable identifier, so the heading identifier cannot be derived`);
const PUSH_RE = new RegExp(`${esc(linesVar)}\\.push\\(`, 'g');
const HEAD_RE = new RegExp(`^\\s*${esc(headingVar)} = (.+);\\s*$`, 'm');
const branches = [];
for (const m of noticeSrc.matchAll(DISC_RE)) {
  const constName = m[1].startsWith("'") ? null : m[1];
  const value = constName ? (clientConsts.find((c) => c.name === constName) || {}).value : m[1].slice(1, -1);
  if (!value) die(1, `LIFECYCLE RED: ${NOTICE} compares against ${m[1]}, which ${CLIENT} does not export as a state`);
  let k = m.index + m[0].length;
  while (/\s/.test(noticeMasked[k])) k++;
  let start = k;
  let end;
  if (noticeMasked[k] === '{') { end = matchBrace(noticeMasked, k); start = k + 1; }
  else end = noticeMasked.indexOf(';', k) + 1;
  const block = noticeSrc.slice(start, end);
  const blockMasked = noticeMasked.slice(start, end);
  const heading = (block.match(HEAD_RE) || [null, null])[1];
  const lines = [];
  for (const p of blockMasked.matchAll(PUSH_RE)) {
    const open = p.index + p[0].length - 1;
    const close = matchBrace(blockMasked, open, '()');
    const stmtStart = Math.max(blockMasked.lastIndexOf(';', p.index), blockMasked.lastIndexOf('{', p.index)) + 1;
    const guard = (ws(block.slice(stmtStart, p.index)).match(/^if \((.*)\)\s*$/) || [null, null])[1];
    lines.push({ text: ws(stripComments(block.slice(open + 1, close), 'js')), guard: guard ? ws(guard) : null });
  }
  const rendersNothing = /return null/.test(block);
  if (!rendersNothing && !heading) die(2, `CANNOT VERIFY: the ${value} branch of ${NOTICE} renders something but sets no ${headingVar}, so the copy extractor is not matching`);
  branches.push({ state: value, line: noticeLine(m.index), renders_nothing: rendersNothing, heading: heading ? ws(heading) : null, lines });
}
if (branches.length === 0) die(2, `CANNOT VERIFY: no state branch found in ${NOTICE}`);
// Non-vacuity: every copy line the component pushes must have been attributed to a branch.
// This is what stops a renamed identifier from emptying the copy rows behind an exit 0.
const pushesInFile = [...noticeMasked.matchAll(PUSH_RE)].length;
const linesExtracted = branches.reduce((n, b) => n + b.lines.length, 0);
if (pushesInFile !== linesExtracted) die(2, `CANNOT VERIFY: ${NOTICE} pushes ${pushesInFile} copy line(s) but ${linesExtracted} were attributed to a state branch`);
for (const c of clientConsts) {
  if (!branches.some((b) => b.state === c.value)) die(1, `LIFECYCLE RED: client state ${c.value} has no branch in ${NOTICE}`);
}
const sharedLines = noticeSpans
  .filter((s) => branches.some((b) => b.lines.some((l) => l.text.includes(`${s.name}(`))))
  .map((s) => ({
    name: s.name,
    line: noticeLine(s.at),
    body: ws(stripComments(noticeSrc.slice(s.bodyOpen + 1, s.bodyClose), 'js')),
    carried_by: branches.filter((b) => b.lines.some((l) => l.text.includes(`${s.name}(`))).map((b) => b.state),
  }));

// pending-payment copy: every switch, text run, attribute string and chip in the rendered
// block, in the order they appear in it.
const pendingSrc = read(PENDING);
const pendingMasked = maskSource(pendingSrc, 'js').masked;
const pendingReturn = pendingMasked.match(/return\s*\(\s*</);
if (!pendingReturn) die(2, `CANNOT VERIFY: no rendered block found in ${PENDING}`);
const pendingParen = pendingMasked.indexOf('(', pendingReturn.index);
const pendingClose = matchBrace(pendingMasked, pendingParen, '()');
const jsx = pendingSrc.slice(pendingParen, pendingClose).replace(/\{\/\*[\s\S]*?\*\/\}/g, (m) => ' '.repeat(m.length));
const hasLetter = (s) => /[A-Za-z]/.test(s);
const pendingCopy = [];
for (const m of jsx.matchAll(/(\w+)\s*\?\s*'([^']+)'\s*:\s*'([^']+)'/g)) pendingCopy.push({ at: m.index, kind: 'switch', flag: m[1], when_true: m[2], when_false: m[3] });
for (const m of jsx.matchAll(/>([^<>{}]+)</g)) { const t = ws(m[1]); if (hasLetter(t)) pendingCopy.push({ at: m.index, kind: 'text', text: t }); }
for (const m of jsx.matchAll(/\}([^<>{}]*[A-Za-z][^<>{}]*)</g)) { const t = ws(m[1]); if (hasLetter(t)) pendingCopy.push({ at: m.index, kind: 'after-expression', text: t }); }
for (const m of jsx.matchAll(/\b(aria-label|title|alt|placeholder)="([^"]+)"/g)) pendingCopy.push({ at: m.index, kind: 'attribute', attribute: m[1], text: ws(m[2]) });
if (pendingCopy.length === 0) die(2, `CANNOT VERIFY: no copy found in the rendered block of ${PENDING}`);
pendingCopy.sort((a, b) => a.at - b.at);
for (const p of pendingCopy) delete p.at;

// ---- 7. the validity constant, derived from the derivation that applies it --------------------
const statusFn = prodFns(DB).find((s) => new RegExp(`->\\s*anyhow::Result<${ENUM}>`).test(dbm.slice(s.at, s.bodyOpen)));
if (!statusFn) die(2, `CANNOT VERIFY: no production fn returns Result<${ENUM}> in ${DB}`);
const statusBodyMasked = bodyMasked(DB, statusFn);
// WHAT COUNTS AS "THE DERIVATION". The status function and everything in this file it
// calls, transitively. The validity constant used to be applied in the status function
// itself; it is now applied one call deeper, in the shared read core, and a derivation
// that only looked at the top frame would refuse a tree that is perfectly honest. The
// refusal below still fires when the constant is absent from the WHOLE derivation, which
// is the condition worth refusing.
const dbProd = prodFns(DB);
const dbSpansByName = new Map(dbProd.map((s) => [s.name, s]));
const calleeNames = (name) => {
  const s = dbSpansByName.get(name);
  if (!s) return [];
  const found = [];
  for (const m of bodyMasked(DB, s).matchAll(/\b([A-Za-z_][A-Za-z0-9_]*)\s*\(/g)) {
    if (m[1] !== name && dbSpansByName.has(m[1]) && !found.includes(m[1])) found.push(m[1]);
  }
  return found;
};
const reachable = new Set([statusFn.name]);
for (const n of reachable) for (const c of calleeNames(n)) reachable.add(c);
const dbConsts = [...rust[DB].src.matchAll(/pub const (\w+): i64 = ([\d_]+);/g)].map((m) => ({ name: m[1], value: Number(m[2].replace(/_/g, '')), line: rust[DB].line(m.index) }));
const derivationBodies = [...reachable]
  .map((n) => dbSpansByName.get(n))
  .filter(Boolean)
  .map((sp) => bodyMasked(DB, sp))
  .join('\n');
const validityCandidates = dbConsts.filter((c) => new RegExp(`\\b${c.name}\\b`).test(derivationBodies));
if (validityCandidates.length !== 1) die(2, `CANNOT VERIFY: expected exactly one integer constant applied across ${statusFn.name} and the functions it calls, found ${validityCandidates.length}`);
const VALIDITY = validityCandidates[0].name;
const validitySecs = validityCandidates[0].value;
const validityUsers = [];
for (const r of rustFiles) {
  for (const s of prodFns(r)) {
    if (bodyMasked(r, s).includes(VALIDITY)) validityUsers.push({ fn: s.name, file: r, line: rust[r].line(s.at) });
  }
}
if (validityUsers.length === 0) die(2, `CANNOT VERIFY: nothing outside tests applies ${VALIDITY}`);

// ---- 8. SQL statements: writers and readers ---------------------------------------------------
const splitTop = splitTopEarly;
const setAssignments = (setList) => {
  const out = {};
  for (const a of splitTop(setList)) {
    const i = a.indexOf('=');
    if (i < 0) continue;
    const col = a.slice(0, i).trim();
    if (/^\w+$/.test(col)) out[col] = a.slice(i + 1).trim();
  }
  return out;
};
/** Index of the parenthesis closing the one at `open`. A VALUES list holds nested calls, so a
 *  non-greedy regex would stop inside one and truncate every expression after it. */
function balanced(s, open) {
  let d = 0;
  for (let i = open; i < s.length; i++) {
    if (s[i] === '(') d++;
    else if (s[i] === ')') { d--; if (d === 0) return i; }
  }
  return -1;
}
function parseWrite(sql) {
  let m;
  if (/^INSERT INTO /i.test(sql)) {
    const tm = sql.match(/^INSERT INTO (?:app\.)?(\w+)\s*\(/i);
    if (!tm) return null;
    const colOpen = tm[0].length - 1;
    const colClose = balanced(sql, colOpen);
    if (colClose < 0) return null;
    const cols = splitTop(sql.slice(colOpen + 1, colClose));
    const source = sql.slice(colClose + 1).trim();
    const vm = /^VALUES\s*\(/i.exec(source);
    // A guarded INSERT SELECT has the same positional binds as VALUES.
    // Accept only bind parameters and a single anti-duplicate predicate.
    const select = /^SELECT (\$\d+(?:\s*,\s*\$\d+)*) WHERE (NOT EXISTS \(SELECT 1 FROM (?:app\.)?(\w+) WHERE \w+\s*=\s*\$\d+(?: AND \w+\s*=\s*\$\d+)*\))$/i.exec(source);
    let vals, rest;
    if (vm) {
      const valOpen = vm[0].length - 1;
      const valClose = balanced(source, valOpen);
      if (valClose < 0) return null;
      vals = splitTop(source.slice(valOpen + 1, valClose));
      rest = source.slice(valClose + 1);
    } else if (select && select[3] === tm[1]) {
      vals = splitTop(select[1]);
      rest = '';
    } else return null;
    if (cols.length !== vals.length) return null;
    const conflict = rest.match(/ON CONFLICT\s*\(([^)]*)\)\s*DO (UPDATE SET (.*?)|NOTHING)(?:\s+WHERE\s+(.*))?$/i);
    const assignments = {};
    cols.forEach((c, i) => { if (vals[i] !== undefined) assignments[c] = vals[i]; });
    return {
      kind: conflict ? (conflict[3] ? 'insert-or-update' : 'insert-or-ignore') : 'insert',
      table: tm[1],
      insert_columns: cols,
      assignments,
      conflict_assignments: conflict && conflict[3] ? setAssignments(conflict[3]) : {},
      conflict_key: conflict ? splitTop(conflict[1]) : [],
      update_columns: conflict && conflict[3] ? Object.keys(setAssignments(conflict[3])) : [],
      where: select ? select[2] : conflict && conflict[4] ? conflict[4].trim() : null,
    };
  }
  if ((m = sql.match(/^UPDATE (?:app\.)?(\w+)\s+SET\s+(.*?)(?:\s+WHERE\s+(.*))?$/i))) {
    const a = setAssignments(m[2]);
    return { kind: 'update', table: m[1], insert_columns: [], assignments: {}, conflict_assignments: a, conflict_key: [], update_columns: Object.keys(a), where: m[3] ? m[3].trim() : null };
  }
  if ((m = sql.match(/^DELETE FROM (?:app\.)?(\w+)(?:\s+WHERE\s+(.*))?$/i))) {
    return { kind: 'delete', table: m[1], insert_columns: [], assignments: {}, conflict_assignments: {}, conflict_key: [], update_columns: [], where: m[2] ? m[2].trim() : null };
  }
  return null;
}
const writes = [];
const reads = [];
// Model nonrecursive, read-only CTEs with a source table in every arm.
// A write, a missing source or a shadowed schema table cannot hide here.
function readCtes(sql) {
  if (!/^WITH /i.test(sql) || /;|\b(?:WITH|UPDATE|INSERT|DELETE|MERGE)\b/i.test(sql.slice(5))) return null;
  let tail = sql.slice(5);
  const aliases = new Set();
  while (tail) {
    const m = /^(\w+) AS\s*\(/i.exec(tail);
    if (!m || aliases.has(m[1]) || Object.hasOwn(tables, m[1].toLowerCase())) return null;
    const end = balanced(tail, m[0].length - 1);
    if (end < 0 || !/^SELECT .+? FROM (?:app\.)?\w+\b/i.test(tail.slice(m[0].length, end).trim())) return null;
    aliases.add(m[1]);
    tail = tail.slice(end + 1).trim();
    if (/^SELECT .+? FROM (?:app\.)?\w+\b/i.test(tail)) return aliases;
    if (!tail.startsWith(',')) return null;
    tail = tail.slice(1).trim();
  }
  return null;
}
for (const r of rustFiles) {
  const f = rust[r];
  for (const s of f.strings) {
    if (isTestPos(r, s.start)) continue;
    const sql = sqlNorm(s.text);
    // Only strings that BEGIN as a statement are graded. Prose can quote a table name and a
    // verb in passing (a refusal message in this codebase does exactly that), and refusing on
    // an English sentence would make the scan a nuisance rather than a check.
    // Leading parentheses are stripped before the test: a statement wrapped in one is still a
    // statement, and dropping it here would put it beyond both refusals below.
    if (!/^(SELECT|INSERT|UPDATE|DELETE|WITH|MERGE)\b/i.test(sql.replace(/^[\s(]+/, ''))) continue;
    const fn = enclosingFn(f.spans, s.start);
    // A statement that touches one of these tables with a write verb ANYWHERE (not only at
    // its start) must parse, or the run refuses: a CTE- or MERGE-wrapped write would
    // otherwise vanish from every section below.
    const touched = [...sql.matchAll(WRITE_VERB)].map((m) => m[2]).filter((t) => ANCHOR_TABLES.includes(t));
    const w = parseWrite(sql);
    if (w) {
      if (w.kind === 'update' && w.update_columns.length === 0 && ANCHOR_TABLES.includes(w.table)) die(2, `CANNOT VERIFY: an UPDATE of ${w.table} in ${r}:${f.line(s.start)} yielded zero columns`);
      writes.push({ ...w, sql, file: r, line: f.line(s.start), fn: fn ? fn.name : null });
      continue;
    }
    if (touched.length) die(2, `CANNOT VERIFY: a write to ${sorted(new Set(touched)).join(', ')} in ${r}:${f.line(s.start)} has a shape this generator cannot parse: ${sql}`);
    // Reads get the same discipline as writes. The set of reads is what the anchored
    // state-table pair is verified against, so a read this scanner cannot classify must
    // refuse rather than disappear: a cross-check fed a silently shortened input is the
    // shape of a gate that cannot fail (the check rule).
    const readTouched = sorted(new Set([...sql.matchAll(/\b(?:FROM|JOIN)\s+(?:app\.)?(\w+)/gi)].map((m) => m[1]).filter((t) => ANCHOR_TABLES.includes(t))));
    const aliases = readCtes(sql);
    const isSelect = /^SELECT\b/i.test(sql) || !!aliases;
    if (readTouched.length && !isSelect) die(2, `CANNOT VERIFY: a statement reading ${readTouched.join(', ')} in ${r}:${f.line(s.start)} does not begin with a form this generator classifies: ${sql}`);
    if (isSelect) {
      // EVERY table a read names, not only the anchored ones. Filtering here would make the
      // anchor check below self-fulfilling: it would be comparing the anchor with a set the
      // anchor itself selected (the check rule, a gate whose input its own caller filters).
      const from = sorted(new Set([...sql.matchAll(/\b(?:FROM|JOIN)\s+(?:app\.)?(\w+)/gi)].map((m) => m[1])));
      for (const t of from) if (!aliases?.has(t)) reads.push({ table: t, sql, file: r, line: f.line(s.start), fn: fn ? fn.name : null });
    }
  }
}
const stateReads = reads.filter((r) => STATE_TABLES.includes(r.table));
if (writes.length === 0) die(2, `CANNOT VERIFY: no SQL write statement found anywhere in ${BACKEND}`);
if (stateReads.length === 0) die(2, `CANNOT VERIFY: no SQL read of a state table found in ${BACKEND}`);
for (const w of writes) {
  if (STATE_TABLES.includes(w.table) && w.file !== DB) die(1, `LIFECYCLE RED: ${w.file}:${w.line} writes ${w.table} outside ${DB}; extend the transition scan before regenerating`);
  // A write whose enclosing function cannot be resolved would be dropped from the transition
  // set, the column audit and the state effects while the audit still reported the column as
  // never written. Every neighbouring anomaly refuses; so does this one.
  if (ANCHOR_TABLES.includes(w.table) && !w.fn) die(2, `CANNOT VERIFY: a write to ${w.table} at ${w.file}:${w.line} sits outside any function this generator can name`);
}

// The state tables the derivation actually reads must be the anchored pair.
const derivedStateTables = sorted(new Set(reads.filter((r) => r.file === DB && reachable.has(r.fn)).map((r) => r.table)));
if (JSON.stringify(derivedStateTables) !== JSON.stringify(sorted(STATE_TABLES))) {
  die(1, `LIFECYCLE RED: the status derivation reads [${derivedStateTables}] but this generator's state-table list is [${sorted(STATE_TABLES)}]`);
}
const derivationReaders = sorted(reachable).filter((n) => stateReads.some((r) => r.file === DB && r.fn === n)).map((n) => {
  const s = dbSpansByName.get(n);
  return { fn: n, file: DB, line: rust[DB].line(s.at), body: bodyOf(DB, s) };
});
const statusDerivation = { fn: statusFn.name, file: DB, line: rust[DB].line(statusFn.at), body: bodyOf(DB, statusFn), readers: derivationReaders };

// ---- 9. transitions, side writes, and the roles of the two state tables -----------------------
const writesIn = (name) => writes.filter((w) => w.file === DB && w.fn === name);
const anyWriterFns = new Set(writes.filter((w) => w.file === DB && w.fn).map((w) => w.fn));
const stateWriterFns = new Set(writes.filter((w) => w.file === DB && STATE_TABLES.includes(w.table) && w.fn).map((w) => w.fn));
const sideWriterFns = new Set(writes.filter((w) => w.file === DB && SIDE_TABLES.includes(w.table) && w.fn).map((w) => w.fn));
if (stateWriterFns.size === 0) die(2, `CANNOT VERIFY: no fn in ${DB} writes a state table`);
if (sideWriterFns.size === 0) die(2, `CANNOT VERIFY: no fn in ${DB} writes a side table`);
const callsIn = (name, pool) => calleeNames(name).filter((c) => pool.has(c));
const closure = new Set(stateWriterFns);
let grew = true;
while (grew) {
  grew = false;
  for (const [name] of dbSpansByName) {
    if (closure.has(name)) continue;
    if (callsIn(name, closure).length) { closure.add(name); grew = true; }
  }
}
const sideComposites = new Set();
for (const [name] of dbSpansByName) {
  if (closure.has(name) || anyWriterFns.has(name)) continue;
  if (callsIn(name, sideWriterFns).length) sideComposites.add(name);
}
const internal = new Set([...closure, ...sideWriterFns, ...sideComposites]);
const calleePool = new Set([...internal, ...anyWriterFns]);
const callersOf = (name) => {
  const out = [];
  for (const r of rustFiles) {
    const f = rust[r];
    for (const m of f.masked.matchAll(new RegExp(`\\b${name}\\s*\\(`, 'g'))) {
      if (/\bfn\s*$/.test(f.masked.slice(Math.max(0, m.index - 4), m.index))) continue;
      const fn = enclosingFn(f.spans, m.index);
      if (fn && fn.name === name) continue;
      out.push({ file: r, line: f.line(m.index), fn: fn ? fn.name : null, test: isTestPos(r, m.index) });
    }
  }
  return out;
};
const statementsOf = (name) => writesIn(name).map(({ file, line, fn, ...rest }) => ({ line, ...rest }));
/** Every statement a function runs, following the functions it composes. */
const transitiveStatements = (name, seen = new Set()) => {
  if (seen.has(name)) return [];
  seen.add(name);
  const own = statementsOf(name).map((s) => ({ ...s, via: null }));
  const down = callsIn(name, calleePool).flatMap((c) => transitiveStatements(c, seen).map((s) => ({ ...s, via: s.via || c })));
  return [...own, ...down];
};
const describeFn = (name) => {
  const s = dbSpansByName.get(name);
  return {
    fn: name,
    file: DB,
    line: rust[DB].line(s.at),
    transaction: /\.begin\s*\(/.test(bodyMasked(DB, s)),
    callees: callsIn(name, calleePool),
    statements: transitiveStatements(name),
    callers: callersOf(name),
  };
};
const byLine = (a, b) => a.line - b.line;
const transitions = [...closure].map(describeFn).sort(byLine);
const sideWrites = [...sideWriterFns, ...sideComposites].filter((n) => !closure.has(n)).map(describeFn).sort(byLine);
for (const t of sideWrites) {
  for (const st of t.statements) {
    if (STATE_TABLES.includes(st.table)) die(1, `LIFECYCLE RED: side writer ${t.fn} touches state table ${st.table}; it belongs in the transition set`);
  }
}
const triggerCallers = (t) => t.callers.filter((c) => !c.test && !(c.file === DB && internal.has(c.fn)));

const readerFns = [];
for (const r of stateReads) {
  let g = readerFns.find((x) => x.file === r.file && x.fn === r.fn);
  if (!g) {
    const span = rust[r.file].spans.find((s) => s.name === r.fn);
    g = { fn: r.fn, file: r.file, line: span ? rust[r.file].line(span.at) : r.line, sql: [] };
    readerFns.push(g);
  }
  g.sql.push({ table: r.table, line: r.line, sql: r.sql });
}
readerFns.sort((a, b) => cmp(a.file, b.file) || a.line - b.line);

// The two state tables' ROLES are derived, not positional: the payment record is the one with
// a label column (a text column with a quoted default that SQL also sets to a literal); the
// account record is the other one.
const labelColumnsFor = (t) => tables[t].columns
  .filter((c) => c.default && /^'[^']*'$/.test(c.default))
  .map((c) => {
    const lits = new Set();
    for (const w of writes.filter((x) => x.table === t)) {
      for (const src of [w.assignments, w.conflict_assignments]) {
        const v = src[c.name];
        const lm = v && String(v).match(/^'([^']*)'$/);
        if (lm) lits.add(lm[1]);
      }
      for (const m of w.sql.matchAll(new RegExp(`\\b${c.name}\\s*=\\s*'([^']*)'`, 'g'))) lits.add(m[1]);
    }
    for (const rd of stateReads.filter((x) => x.table === t)) {
      for (const m of rd.sql.matchAll(new RegExp(`\\b${c.name}\\s*=\\s*'([^']*)'`, 'g'))) lits.add(m[1]);
    }
    return { column: c.name, default: c.default.slice(1, -1), literals_in_sql: sorted(lits) };
  })
  .filter((c) => c.literals_in_sql.length > 0);
const labelled = STATE_TABLES.filter((t) => labelColumnsFor(t).length > 0);
if (labelled.length !== 1) die(2, `CANNOT VERIFY: expected exactly one state table with a label column, found ${labelled.length} (${labelled.join(', ')})`);
const PAYMENT_TABLE = labelled[0];
const ACCOUNT_TABLE = STATE_TABLES.find((t) => t !== PAYMENT_TABLE);
if (!ACCOUNT_TABLE) die(2, 'CANNOT VERIFY: the two state tables could not be told apart by role');
const labelColumns = labelColumnsFor(PAYMENT_TABLE);

// ---- 10. column audit -------------------------------------------------------------------------
const distinctWrites = [];
for (const t of transitions) for (const s of t.statements) {
  if (!distinctWrites.some((x) => x.table === s.table && x.line === s.line && x.kind === s.kind)) distinctWrites.push(s);
}
const accountReads = stateReads.filter((r) => r.table === ACCOUNT_TABLE);
const columnAudit = tables[ACCOUNT_TABLE].columns.map((c) => {
  const word = new RegExp(`\\b${c.name}\\b`);
  const writers = distinctWrites.filter((w) => w.table === ACCOUNT_TABLE && (w.insert_columns.includes(c.name) || w.update_columns.includes(c.name))).length;
  const migrationWriters = tables[ACCOUNT_TABLE].data_writes.filter((d) => d.columns.includes(c.name)).length;
  const readers = accountReads.filter((r) => word.test(r.sql)).length;
  return { column: c.name, writers, migration_writers: migrationWriters, readers };
});
const neverWritten = columnAudit.filter((c) => c.writers === 0 && c.migration_writers === 0).map((c) => c.column);
const neverRead = columnAudit.filter((c) => c.readers === 0).map((c) => c.column);

// ---- 11. what a write does to the state, and the transition that writes nothing ---------------
// The columns that decide the state are the ones the derivation's own reads name.
const derivationSql = stateReads.filter((r) => r.file === DB && reachable.has(r.fn));
const decidingColumns = {};
for (const t of STATE_TABLES) {
  decidingColumns[t] = tables[t].columns.map((c) => c.name).filter((n) => derivationSql.some((r) => r.table === t && new RegExp(`\\b${n}\\b`).test(r.sql)));
}
const stateEffects = [];
for (const w of distinctWrites) {
  if (!STATE_TABLES.includes(w.table)) continue;
  const assigns = { ...w.assignments, ...w.conflict_assignments };
  const decisive = Object.entries(assigns).filter(([c]) => decidingColumns[w.table].includes(c));
  // The function that RUNS the statement, not the first composite that reaches it: a statement
  // reached through a callee is marked via, and naming the caller here would credit the write
  // to the wrong function.
  const owner = transitions.find((t) => t.statements.some((s) => s.table === w.table && s.line === w.line && !s.via))
    || transitions.find((t) => t.statements.some((s) => s.table === w.table && s.line === w.line));
  const other = sorted(new Set([...w.insert_columns, ...w.update_columns].filter((c) => !decidingColumns[w.table].includes(c))));
  stateEffects.push({
    table: w.table,
    kind: w.kind,
    line: w.line,
    in_transition: owner ? owner.fn : null,
    on_insert: Object.entries(w.assignments).filter(([c]) => decidingColumns[w.table].includes(c)).map(([c, v]) => `${c} = ${v}`),
    on_conflict: Object.entries(w.conflict_assignments).filter(([c]) => decidingColumns[w.table].includes(c)).map(([c, v]) => `${c} = ${v}`),
    other_columns: other,
    touches_no_deciding_column: decisive.length === 0,
  });
}
for (const t of STATE_TABLES) {
  for (const d of tables[t].data_writes) {
    stateEffects.push({ table: t, kind: `migration ${d.verb.toLowerCase()}`, line: null, in_transition: d.migration, on_insert: [], on_conflict: d.columns.filter((c) => decidingColumns[t].includes(c)), other_columns: d.columns.filter((c) => !decidingColumns[t].includes(c)), touches_no_deciding_column: !d.columns.some((c) => decidingColumns[t].includes(c)) });
  }
}
// The lower bounds the derivation compares against, and the functions that compute the value
// they are compared to. No count and no name is asserted here: what is extracted is the
// predicates and the constant, and a reader draws the conclusion.
const windowPredicates = sorted(new Set(derivationSql.flatMap((r) => [...r.sql.matchAll(/([A-Za-z_(),. ]*?)\s*>=\s*\$\d+/g)].map((m) => ws(m[1])))));
// The functions that compute the value those bounds are compared TO: the validity users the
// derivation can actually reach. A function that merely applies the same constant elsewhere is
// not computing this cutoff, and naming it here would describe the wrong call.
const windowCutoffFns = validityUsers.filter((u) => u.file === DB && u.fn !== statusFn.name && reachable.has(u.fn)).map((u) => u.fn);
const lowerBounds = {
  predicates: windowPredicates,
  constant: VALIDITY,
  seconds: validitySecs,
  cutoff_computed_by: windowCutoffFns,
  written_by_any_statement: false,
};
if (windowPredicates.length === 0) die(2, `CANNOT VERIFY: the derivation applies no lower-bound predicate, so what bounds a state cannot be described`);
// Whether any extracted statement writes the value these bounds compare against is derived,
// not assumed: if one ever did, the sentence below would be wrong.
lowerBounds.written_by_any_statement = distinctWrites.some((w) => STATE_TABLES.includes(w.table)
  && Object.keys({ ...w.assignments, ...w.conflict_assignments }).some((c) => windowPredicates.some((p) => new RegExp(`\\b${c}\\b`).test(p))));

// ---- 12. account-writing paths, the refusal function, and the constants ------------------------
const refusal = findFn(VERIFIER, REFUSAL_FN);
if (!refusal) die(2, `CANNOT VERIFY: ${REFUSAL_FN} not found in ${VERIFIER}`);
const refusalBody = bodyOf(VERIFIER, refusal);
const refusalReturns = [...refusalBody.matchAll(/\breturn\b[^;]*;/g)].map((m) => ws(m[0]));
const constants = [];
for (const r of [VERIFIER, RESOLVER]) {
  for (const m of rust[r].src.matchAll(/^pub const (\w+): ([^=]+?) = (.+);\s*$/gm)) {
    constants.push({ file: r, line: rust[r].line(m.index), name: m[1], type: m[2].trim(), value: m[3].trim(), referenced_by: [] });
  }
}
if (constants.length === 0) die(2, 'CANNOT VERIFY: no public constants in the verifier or the resolver');
const accountPaths = [];
for (const t of transitions) {
  const touches = t.statements.filter((s) => s.table === ACCOUNT_TABLE);
  if (touches.length === 0) continue;
  const grants = touches.some((s) => Object.keys({ ...s.assignments, ...s.conflict_assignments }).some((c) => decidingColumns[ACCOUNT_TABLE].includes(c)));
  for (const c of triggerCallers(t)) {
    let p = accountPaths.find((x) => x.fn === c.fn && x.file === c.file);
    if (!p) {
      const span = rust[c.file].spans.find((s) => s.name === c.fn);
      const body = span ? bodyMasked(c.file, span) : '';
      p = {
        fn: c.fn,
        file: c.file,
        line: span ? rust[c.file].line(span.at) : c.line,
        routes: routeOf(c.fn),
        via: [],
        writes_a_deciding_column: false,
        calls_refusal_fn: new RegExp(`\\b${REFUSAL_FN}\\s*\\(`).test(body),
        constants_referenced: constants.filter((k) => new RegExp(`\\b${k.name}\\b`).test(body)).map((k) => k.name),
        state_readers_called: sorted(new Set(calleeNames(c.fn).concat([...dbSpansByName.keys()].filter((n) => new RegExp(`\\b${n}\\s*\\(`).test(body))).filter((n) => stateReads.some((rd) => rd.fn === n)))),
      };
      accountPaths.push(p);
    }
    p.via.push(`${t.fn}@${c.line}`);
    if (grants) p.writes_a_deciding_column = true;
  }
}
if (accountPaths.length === 0) die(2, `CANNOT VERIFY: no production caller of a transition writing ${ACCOUNT_TABLE} was found`);
accountPaths.sort((a, b) => cmp(a.file, b.file) || a.line - b.line);
for (const k of constants) k.referenced_by = accountPaths.filter((p) => p.constants_referenced.includes(k.name)).map((p) => p.fn);
const refusalCallers = callersOf(REFUSAL_FN).filter((c) => !c.test);
const trigger = { fn: REFUSAL_FN, file: VERIFIER, line: rust[VERIFIER].line(refusal.at), body: refusalBody, returns: refusalReturns, production_callers: refusalCallers, constants };

// ---- 13. side-table writes made by the pipeline ------------------------------------------------
const pipelineFns = new Set(transitions.flatMap((t) => t.callers.filter((c) => !c.test).map((c) => `${c.file}:${c.fn}`)));
for (const t of transitions) pipelineFns.add(`${DB}:${t.fn}`);
const pipelineSideWrites = [];
for (const name of [...sideWriterFns, ...sideComposites]) {
  // A function that also writes a state table is a transition and is reported in section 4.
  if (closure.has(name)) continue;
  for (const c of callersOf(name)) {
    if (c.test || !pipelineFns.has(`${c.file}:${c.fn}`)) continue;
    const f = rust[c.file];
    const at = [...f.masked.matchAll(new RegExp(`\\b${name}\\s*\\(`, 'g'))].map((m) => m.index).find((i) => f.line(i) === c.line);
    if (at === undefined) continue;
    const open = f.masked.indexOf('(', at);
    const close = matchBrace(f.masked, open, '()');
    const lit = f.strings.find((s) => s.start > open && s.end < close);
    const target = writes.filter((w) => w.file === DB && SIDE_TABLES.includes(w.table) && (w.fn === name || callsIn(name, sideWriterFns).includes(w.fn))).map((w) => w.table);
    pipelineSideWrites.push({ tables: sorted(new Set(target)), label: lit ? lit.text : null, via: name, file: c.file, line: c.line, caller_fn: c.fn });
  }
}
pipelineSideWrites.sort((a, b) => cmp(a.file, b.file) || a.line - b.line);

// ---- 14. which tests pin each state -------------------------------------------------------------
const wireCallers = callersOf(wire.span.name).filter((c) => !c.test && c.fn);
const wireRoutes = sorted(new Set(wireCallers.flatMap((c) => routeOf(c.fn))));
const pinAnchors = sorted(new Set([ENUM, ...stateKeys, wire.span.name, ...wireCallers.map((c) => c.fn), ...wireRoutes.map((r) => r.split(' ')[1]), ...matchSites.map((s) => s.fn), ...matchSites.flatMap((s) => s.routes.map((r) => r.split(' ')[1]))]));
const jsTestFiles = [];
const otherSurfaces = [];
const clientBase = path.basename(CLIENT, '.js');
const noticeBase = path.basename(NOTICE, '.jsx');
{
  const files = [];
  const walk = (d) => {
    for (const e of readdirSync(d, { withFileTypes: true }).sort((a, b) => cmp(a.name, b.name))) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.(js|jsx)$/.test(e.name)) files.push(p);
    }
  };
  const fdir = path.join(ROOT, FRONTEND);
  if (!existsSync(fdir)) die(2, `CANNOT VERIFY: ${FRONTEND} missing`);
  walk(fdir);
  // Copy the notice renders, headings included, as plain runs long enough to identify.
  const plainRuns = [];
  for (const text of [...branches.flatMap((b) => [b.heading, ...b.lines.map((l) => l.text)]).filter(Boolean), ...sharedLines.map((s) => s.body)]) {
    for (const run of text.split(/\$\{[^}]*\}|['"`]|\\n/)) {
      const t = ws(run);
      if (t.length >= RUN_MIN && hasLetter(t)) plainRuns.push(t);
    }
  }
  for (const p of files) {
    const r = rel(p);
    if (r === CLIENT || r === NOTICE || r === PENDING) continue;
    const src = readFileSync(p, 'utf8').replace(/\r\n/g, '\n');
    const isTest = /\.(test|spec)\.(js|jsx)$/.test(r);
    // What a file IMPORTS, read from its import statements. A file that merely mentions the
    // client module or the copy component in a comment does not render from either, and
    // crediting it would put a surface in the table that reads nothing.
    const srcCode = maskSource(src, 'js').masked;
    const imports = [];
    for (const m of src.matchAll(/import\s+([^;]*?)\s+from\s+['"]([^'"]+)['"]/g)) {
      const from = m[2];
      if (!from.includes(clientBase) && !from.includes(noticeBase)) continue;
      const clause = m[1];
      const names = [];
      const braces = clause.match(/\{([^}]*)\}/);
      if (braces) for (const part of braces[1].split(',')) {
        const nm = part.trim().split(/\s+as\s+/).pop().trim();
        if (nm) names.push(nm);
      }
      const dflt = clause.replace(/\{[^}]*\}/, '').replace(/^\s*,|,\s*$/g, '').trim();
      if (dflt && /^[A-Za-z_$][\w$]*$/.test(dflt)) names.push(dflt);
      imports.push({ from, names });
    }
    const importsClient = imports.length > 0;
    if (isTest) {
      if (!src.includes(clientBase) && !src.includes(noticeBase)) continue;
      note(r);
      const masked = maskSource(src, 'js').masked;
      const cases = [];
      for (const m of masked.matchAll(/\b(?:it|test)\(\s*(['"`])/g)) {
        const lit = src.slice(m.index + m[0].length - 1);
        const q = m[1];
        const endQ = lit.indexOf(q, 1);
        const title = lit.slice(1, endQ);
        const bodyOpen = masked.indexOf('{', m.index + m[0].length + endQ);
        const bodyClose = bodyOpen >= 0 ? matchBrace(masked, bodyOpen) : -1;
        if (bodyClose > 0) cases.push({ title, start: bodyOpen, end: bodyClose });
      }
      const fixtures = [];
      for (const m of masked.matchAll(/^const (\w+) = \{/gm)) {
        const close = matchBrace(masked, m.index + m[0].length - 1);
        const body = src.slice(m.index, close);
        const sm = body.match(new RegExp(`\\b${STATE_KEY}\\s*:\\s*'([^']+)'`));
        if (sm) fixtures.push({ name: m[1], state: sm[1] });
      }
      jsTestFiles.push({ rel: r, src, cases, fixtures });
      continue;
    }
    if (!importsClient) continue;
    // A surface that renders from the same status body. Report which client exports it uses
    // and any copy sentence it repeats from the notice, so a change to one is visible here.
    // Reported as used only when the imported name also appears in a code position.
    const imported = sorted(new Set(imports.flatMap((im) => im.names).filter((n) => new RegExp(`\\b${esc(n)}\\b`).test(srcCode))));
    if (imported.length === 0) continue;
    note(r);
    const col = collapse(src);
    const line = lineIndex(src);
    // Match the OPENING of each sentence, not the whole of it: a surface that repeats a
    // promise while diverging later is exactly the drift worth seeing, and an exact match
    // would hide it. What is reported is what the other file says, from the match point.
    // EVERY occurrence, not the first: a page that makes the same promise in three places has
    // three places to change, and reporting one of them would understate the work.
    const repeats = [];
    for (const run of plainRuns) {
      const needle = ws(run).slice(0, RUN_MIN);
      let i = -1;
      while ((i = col.text.indexOf(needle, i + 1)) >= 0) {
        const at = line(col.map[i]);
        const said = col.text.slice(i, i + RUN_SHOW).trim();
        if (!repeats.some((x) => x.line === at && x.says === said)) repeats.push({ line: at, opening: needle, says: said });
      }
    }
    repeats.sort((a, b) => a.line - b.line || cmp(a.says, b.says));
    otherSurfaces.push({ file: r, uses: imported, repeats_notice_copy: repeats });
  }
}
if (jsTestFiles.length === 0) die(2, `CANNOT VERIFY: no frontend test reads the client state module or the copy component`);
if (!jsTestFiles.some((t) => t.cases.length > 0)) die(2, 'CANNOT VERIFY: the frontend test scan found no test callbacks');
otherSurfaces.sort((a, b) => cmp(a.file, b.file));
function pinnedBy(value, variant, backendRecognised) {
  const found = new Set();
  const quoted = [`"${value}"`, `'${value}'`, `\`${value}\``];
  for (const r of backendRecognised ? rustFiles : []) {
    const f = rust[r];
    const needles = [...quoted];
    if (variant) needles.push(`${ENUM}::${variant}`);
    for (const nd of needles) {
      let i = -1;
      while ((i = f.src.indexOf(nd, i + 1)) >= 0) {
        if (!isTestPos(r, i)) continue;
        const fn = enclosingFn(f.spans, i);
        if (!fn) continue;
        const body = f.src.slice(fn.at, fn.bodyClose);
        if (!pinAnchors.some((a) => body.includes(a))) continue;
        found.add(`${r}: ${fn.name}`);
      }
    }
  }
  const constName = (clientConsts.find((c) => c.value === value) || {}).name;
  const wireless = !wireArms.some((a) => a.state === value);
  for (const t of jsTestFiles) {
    const needles = [...quoted];
    if (constName) needles.push(constName);
    for (const fx of t.fixtures) if (fx.state === value) needles.push(fx.name);
    for (const c of t.cases) {
      const body = t.src.slice(c.start, c.end);
      if (needles.some((nd) => new RegExp(`(^|[^A-Za-z0-9_])${esc(nd)}($|[^A-Za-z0-9_])`).test(body))) { found.add(`${t.rel}: ${c.title}`); continue; }
      // A state the backend never sends has no literal to match on: it is what the client
      // reports for a body that is not an answer, so a case that passes nothing is its pin.
      if (wireless && new RegExp(`\\b(?:${esc(noticeBase)}|${esc(readFn.name)}|${esc(entitlementFn.name)}|render)\\s*\\(\\s*null\\s*\\)`).test(body)) found.add(`${t.rel}: ${c.title}`);
    }
  }
  return sorted(found);
}

// ---- 15. assemble the state rows ----------------------------------------------------------------
const rows = clientConsts.map((c) => {
  const arm = wireArms.find((a) => a.state === c.value) || null;
  const variant = arm ? arm.variant : null;
  const branch = branches.find((b) => b.state === c.value);
  return {
    state: c.value,
    client_constant: c.name,
    backend_recognised: c.backend_recognised,
    backend_variant: variant,
    variant_fields: variant ? (variants.find((v) => v.name === variant) || {}).fields : [],
    wire_body: arm ? arm.body : null,
    wire_fn: arm ? arm.fn : null,
    match_site_arms: matchSites.map((s) => ({ fn: s.fn, routes: s.routes, arm: (s.arms.find((a) => a.state === c.value) || {}).text || null })),
    ui: { heading: branch.heading, lines: branch.lines, renders_nothing: branch.renders_nothing },
    pinned_by_tests: pinnedBy(c.value, variant, c.backend_recognised),
  };
});
for (const r of rows) {
  if (r.backend_recognised && !r.wire_body) die(1, `LIFECYCLE RED: state ${r.state} is backend-recognised but has no wire body`);
}

// ---- 16. output ---------------------------------------------------------------------------------
// What protects this output, checked rather than claimed.
const gateFile = path.join(ROOT, DRIFT_GATE);
const runnerFile = path.join(ROOT, LOCAL_GATE);
const protection = {
  gate: DRIFT_GATE,
  gate_present: existsSync(gateFile),
  runner: LOCAL_GATE,
  runner_present: existsSync(runnerFile),
  gate_invoked_by_runner: existsSync(runnerFile) && readFileSync(runnerFile, 'utf8').includes(DRIFT_GATE),
};
const data = {
  generator: 'scripts/generate-account-lifecycle.mjs',
  rule: 'Generated from the sources listed. Do not edit by hand: regenerate and commit with the source change that moved it.',
  protection,
  sources: SOURCES,
  scan_anchors: {
    status_enum: ENUM,
    state_tables: STATE_TABLES,
    state_tables_verified_against: statusDerivation.fn,
    side_tables: SIDE_TABLES,
    refusal_fn: REFUSAL_FN,
    migrations_scanned: migrationFiles.map((f) => `${MIGRATIONS}/${f}`),
    everything_else_is_derived: [
      `the wire function (${wire.span.name}) by shape`,
      `the recognised-state array (${statesArray.name}) by membership`,
      `the read function (${readFn.name}) and the entitlement function (${entitlementFn.name}) by what they call`,
      `the copy identifiers (${headingVar}, ${linesVar}) and the branch discriminator (${DISC}) from the rendered block`,
      `the validity constant (${VALIDITY}) from the derivation that applies it`,
      `the role of each state table from whether it carries a label column`,
    ],
  },
  schema: Object.fromEntries(ANCHOR_TABLES.map((t) => [t, tables[t]])),
  validity: { constant: VALIDITY, secs: validitySecs, days: validitySecs / 86400, applied_by: validityUsers },
  states: {
    backend_enum: { name: ENUM, file: DB, line: enumLine, variants },
    wire: { file: MAIN, state_key: STATE_KEY, state_bearing_keys: sorted(stateKeys), fn: wire.span.name, served_by: wireCallers.map((c) => ({ fn: c.fn, file: c.file, line: c.line, routes: routeOf(c.fn) })), routes: wireRoutes, arms: wireArms },
    match_sites: matchSites,
    client: { file: CLIENT, states_array: statesArray, read_fn: readFn.name, entitlement_fn: entitlementFn.name, constants: clientConsts, read_rule: readRule, entitlement_rule: entitlementRule },
    ui: { file: NOTICE, discriminator: DISC, heading_var: headingVar, lines_var: linesVar, pushes_in_file: pushesInFile, shared_lines: sharedLines, branches },
    pending_payment_ui: { file: PENDING, copy: pendingCopy },
    other_surfaces: otherSurfaces,
    test_pin_method: { backend_anchors: pinAnchors, frontend_fixtures: jsTestFiles.map((t) => ({ file: t.rel, fixtures: t.fixtures })) },
    rows,
  },
  payment_record: { table: PAYMENT_TABLE, label_columns: labelColumns },
  status_derivation: statusDerivation,
  readers: readerFns,
  transitions,
  side_writes: sideWrites,
  state_effects: { deciding_columns: decidingColumns, writes: stateEffects, lower_bounds: lowerBounds },
  column_audit: { table: ACCOUNT_TABLE, columns: columnAudit, never_written: neverWritten, never_read: neverRead },
  account_writing_paths: accountPaths,
  trigger,
  pipeline_side_writes: pipelineSideWrites,
  counts: {
    states: rows.length,
    backend_variants: variants.length,
    wire_arms: wireArms.length,
    match_sites: matchSites.length,
    transitions: transitions.length,
    side_writes: sideWrites.length,
    distinct_write_statements: distinctWrites.length,
    reader_fns: readerFns.length,
    account_writing_paths: accountPaths.length,
    other_surfaces: otherSurfaces.length,
    pipeline_side_writes: pipelineSideWrites.length,
    tests_pinning_states: new Set(rows.flatMap((r) => r.pinned_by_tests)).size,
  },
};

// ---- markdown -----------------------------------------------------------------------------------
const cell = (s) => String(s ?? '').replace(/\|/g, '\\|').replace(/\n/g, ' ');
const code = (s) => '```\n' + s + '\n```';
const routeLabel = (rs) => (rs.length ? rs.join(', ') : 'no registered route');
const md = [];
md.push('# Account lifecycle truth table (generated)');
md.push('');
md.push('Generated by scripts/generate-account-lifecycle.mjs. Do not edit by hand: regenerate at every');
md.push('phase exit and commit the result with the source change that moved it.');
md.push('');
md.push(protection.gate_present
  ? `What protects it, checked at generation time: ${protection.gate} is present, and ${protection.runner} ${protection.gate_invoked_by_runner ? 'invokes it' : 'DOES NOT invoke it, so nothing runs it for you'}.`
  : `What protects it: NOTHING. ${protection.gate} is absent from this tree, so this document is unguarded.`);
md.push('');
md.push('Every row below was extracted from the sources it cites. The generator carries these anchors,');
md.push('which say where it looks, and nothing else that describes the lifecycle:');
md.push('');
md.push(`- status enum: ${ENUM}`);
md.push(`- state tables: ${STATE_TABLES.join(', ')}, verified at every run against the tables ${statusDerivation.fn} reads`);
md.push(`- side tables scanned: ${SIDE_TABLES.join(', ')}`);
md.push(`- the function whose refusal body is printed: ${REFUSAL_FN}`);
md.push(`- the file paths listed under Sources`);
md.push('');
md.push('Everything else is derived by shape, and a rename of any of them refuses rather than shrinking:');
md.push('');
for (const d of data.scan_anchors.everything_else_is_derived) md.push(`- ${d}`);
md.push('');
md.push('Sources scanned:');
md.push('');
for (const s of SOURCES) md.push(`- ${s}`);
md.push('');
md.push(`Counts: ${data.counts.states} states, ${data.counts.backend_variants} backend enum variants, ${data.counts.wire_arms} wire arms, ${data.counts.match_sites} other match site(s), ${data.counts.transitions} transition functions carrying ${data.counts.distinct_write_statements} distinct write statements, ${data.counts.side_writes} side writers, ${data.counts.reader_fns} reader functions, ${data.counts.account_writing_paths} account-writing paths, ${data.counts.other_surfaces} other surfaces rendering from the status body, ${data.counts.pipeline_side_writes} side-table writes from the pipeline, ${data.counts.tests_pinning_states} tests pinning a state.`);
md.push('');

md.push('## 1. States');
md.push('');
md.push(`Client constants (${CLIENT}): ${clientConsts.length}, of which ${clientConsts.filter((c) => c.backend_recognised).length} are listed in ${statesArray.name} as backend answers. Enum ${ENUM} (${DB}:${enumLine}): ${variants.length} variants. Wire function ${wire.span.name}, served by ${wireCallers.map((c) => `${c.fn} (${routeLabel(routeOf(c.fn))})`).join(', ') || 'no production caller'}: ${wire.arms.length} enum arms; ${wireArms.length - wire.arms.length} further wire state(s) found in other json bodies of the same shape (${wireArms.filter((a) => !a.variant).map((a) => `${a.state} in ${a.fn}`).join(', ') || 'none'}). The wire key carrying the state is \`${STATE_KEY}\`; keys carrying a state in the functions that match on the enum: ${sorted(stateKeys).map((k) => `\`${k}\``).join(', ')}.`);
md.push('');
md.push('| State (wire value) | Client constant | Backend variant | Variant fields | Wire body | Copy branch |');
md.push('|---|---|---|---|---|---|');
for (const r of rows) {
  const fields = r.variant_fields.map((f) => `${f.name}: ${f.type}`).join(', ') || '(none)';
  const wireCell = r.wire_body ? `yes (${r.wire_fn})` : (r.backend_recognised ? 'MISSING' : 'none (client-only)');
  const uncond = r.ui.lines.filter((l) => !l.guard).length;
  const cond = r.ui.lines.length - uncond;
  const copy = r.ui.renders_nothing ? 'renders nothing' : `heading + ${uncond} line(s)${cond ? ` (+${cond} conditional)` : ''}`;
  md.push(`| ${cell(r.state)} | ${cell(r.client_constant)} | ${cell(r.backend_variant || '(none)')} | ${cell(fields)} | ${wireCell} | ${copy} |`);
}
md.push('');
md.push('### 1a. Per state: the wire body, every other match site, the copy, the tests');
md.push('');
for (const r of rows) {
  md.push(`#### ${r.state}`);
  md.push('');
  if (r.wire_body) {
    md.push(`Wire body (${MAIN}, ${r.wire_fn}), per key:`);
    md.push('');
    md.push('| key | value |');
    md.push('|---|---|');
    for (const [k, v] of Object.entries(r.wire_body)) md.push(`| ${cell(k)} | ${cell(v)} |`);
    md.push('');
  } else {
    md.push(`Wire body: none found. No json body in ${MAIN} with the shape the enum arms share carries this value.`);
    md.push('');
  }
  for (const s of r.match_site_arms) {
    md.push(`Arm in ${s.fn} (${routeLabel(s.routes)}): ${s.arm ? '' : 'NONE'}`);
    if (s.arm) { md.push(''); md.push(code(s.arm)); }
    md.push('');
  }
  if (r.ui.renders_nothing) {
    md.push(`Copy (${NOTICE}): renders nothing.`);
  } else {
    md.push(`Copy (${NOTICE}):`);
    md.push('');
    md.push(`- heading: ${r.ui.heading}`);
    for (const l of r.ui.lines) md.push(`- line${l.guard ? ` (only when ${l.guard})` : ''}: ${l.text}`);
  }
  md.push('');
  md.push(r.pinned_by_tests.length ? 'Pinned by tests (matched by the method in section 1b):' : 'Pinned by tests (matched by the method in section 1b): NONE FOUND.');
  md.push('');
  for (const t of r.pinned_by_tests) md.push(`- ${t}`);
  md.push('');
}
md.push('### 1b. Shared copy, client rules, other surfaces, and how test pins were matched');
md.push('');
for (const s of sharedLines) {
  md.push(`Shared sentence ${s.name} (${NOTICE}:${s.line}), carried by: ${s.carried_by.join(', ')}:`);
  md.push('');
  md.push(code(s.body));
  md.push('');
}
if (sharedLines.length === 0) { md.push('No branch line calls a function defined in the copy component.'); md.push(''); }
md.push(`Client read rule (${CLIENT}, ${readFn.name}): \`${readRule}\``);
md.push('');
md.push(`Client entitlement rule (${CLIENT}, ${entitlementFn.name}): \`${entitlementRule}\``);
md.push('');
md.push(`Other surfaces under ${FRONTEND} that render from the same status body, what they use, and what they say where they repeat the opening of a heading or a line the copy component renders. The match is on the first ${RUN_MIN} characters of a run of at least ${RUN_MIN} plain characters, and what is shown is the next ${RUN_SHOW} characters of the other file, so a surface that begins the same promise and then diverges is visible as a divergence:`);
md.push('');
if (otherSurfaces.length === 0) md.push('- none found');
for (const s of otherSurfaces) {
  md.push(`- ${s.file}: uses ${s.uses.join(', ')}`);
  for (const rp of s.repeats_notice_copy) md.push(`  - line ${rp.line} says: ${rp.says}`);
}
md.push('');
md.push(`Backend test pins require the test body to mention one of: ${pinAnchors.map((a) => `\`${a}\``).join(', ')}, and the state literal or enum variant. Frontend test pins require the state literal, its client constant, or one of these module-level fixtures inside the test callback; for a state the backend never sends, a callback that passes nothing to the copy component or to a client reader counts instead.`);
md.push('');
for (const t of jsTestFiles) md.push(`- ${t.rel}: ${t.fixtures.map((f) => `${f.name} (${f.state})`).join(', ') || '(no fixtures)'}`);
md.push('');

md.push('## 2. How the backend decides the state');
md.push('');
md.push(`Validity constant: ${VALIDITY} = ${data.validity.secs} seconds (${data.validity.days} days), ${DB}.`);
md.push('');
md.push(`Derivation (${DB}:${statusDerivation.line}, ${statusDerivation.fn}):`);
md.push('');
md.push(code(statusDerivation.body));
md.push('');
for (const rd of statusDerivation.readers) {
  if (rd.fn === statusDerivation.fn) continue;
  md.push(`It reads through ${rd.fn} (${rd.file}:${rd.line}):`);
  md.push('');
  md.push(code(rd.body));
  md.push('');
}
md.push('Production functions that apply the validity constant:');
md.push('');
for (const u of validityUsers) md.push(`- ${u.fn} (${u.file}:${u.line})`);
md.push('');
md.push(`Every SQL read of ${STATE_TABLES.join(' or ')} outside tests, by the function that runs it:`);
md.push('');
for (const g of readerFns) {
  md.push(`- ${g.fn || '(module level)'} (${g.file}:${g.line})`);
  for (const s of g.sql) md.push(`  - ${s.table} @${s.line}: \`${cell(s.sql)}\``);
}
md.push('');

md.push('## 3. Payment record labels and the copy while a payment is pending');
md.push('');
md.push(`${PAYMENT_TABLE} is the state table with a label column, which is how this generator tells the two apart. Columns with a quoted default that SQL also sets or compares to a literal:`);
md.push('');
md.push('| column | default | literals used in SQL |');
md.push('|---|---|---|');
for (const c of labelColumns) md.push(`| ${cell(c.column)} | ${cell(c.default)} | ${cell(c.literals_in_sql.join(', '))} |`);
md.push('');
md.push(`Copy in the rendered block of ${PENDING}, in the order it appears there:`);
md.push('');
for (const p of pendingCopy) {
  if (p.kind === 'switch') md.push(`- switch on \`${p.flag}\`: when true "${p.when_true}"; when false "${p.when_false}"`);
  else if (p.kind === 'attribute') md.push(`- ${p.attribute}: ${p.text}`);
  else md.push(`- ${p.kind}: ${p.text}`);
}
md.push('');

const renderStatement = (s) => {
  md.push(`- ${s.kind} ${s.table} @${s.line}${s.via ? ` (via ${s.via})` : ''}`);
  if (s.insert_columns.length) md.push(`  - inserts: ${s.insert_columns.join(', ')}`);
  if (s.conflict_key.length) md.push(`  - conflict key: ${s.conflict_key.join(', ')}`);
  if (s.update_columns.length) md.push(`  - updates: ${s.update_columns.join(', ')}`);
  if (s.where) md.push(`  - where: \`${cell(s.where)}\``);
  md.push(`  - sql: \`${cell(s.sql)}\``);
};
const renderFn = (t) => {
  md.push(`### ${t.fn} (${t.file}:${t.line})${t.transaction ? ' - opens a transaction in its own body' : ''}`);
  md.push('');
  if (t.callees.length) { md.push(`Composes: ${t.callees.join(', ')}`); md.push(''); }
  for (const s of t.statements) renderStatement(s);
  const trig = triggerCallers(t);
  const testCallers = t.callers.filter((c) => c.test).length;
  const inner = t.callers.filter((c) => !c.test && c.file === DB && internal.has(c.fn)).map((c) => c.fn);
  md.push(trig.length ? 'Called outside tests and outside this set by:' : 'Called outside tests and outside this set by: NOTHING.');
  for (const c of trig) md.push(`- ${c.fn || '(module level)'} (${c.file}:${c.line}; ${routeLabel(routeOf(c.fn))})`);
  if (inner.length) md.push(`Also composed by: ${sorted(new Set(inner)).join(', ')}`);
  md.push(`Test callers: ${testCallers}`);
  md.push('');
};
md.push('## 4. Transitions');
md.push('');
md.push(`Every function in ${DB} that writes ${STATE_TABLES.join(' or ')}, or composes one that does. Each lists`);
md.push('every statement it runs, including the ones its composed functions run in the same call, which');
md.push('are marked via. A statement listed under two functions is the same statement.');
md.push('');
for (const t of transitions) renderFn(t);
md.push('## 4b. Side-table writes');
md.push('');
md.push(`Functions in ${DB} that write one of the scanned side tables (${SIDE_TABLES.join(', ')}) and thin wrappers`);
md.push(`around them. Checked at generation time: none of their statements writes ${STATE_TABLES.join(' or ')}.`);
md.push('');
for (const t of sideWrites) renderFn(t);

md.push('## 5. What a write does to the state, and the bounds it is read against');
md.push('');
md.push('The columns that decide a state are the ones the derivation of section 2 names in its own SQL:');
md.push('');
for (const [t, cols] of Object.entries(decidingColumns)) md.push(`- ${t}: ${cols.length ? cols.join(', ') : '(none)'}`);
md.push('');
md.push('| write | in | deciding columns it sets on insert | on conflict or update | other columns it touches |');
md.push('|---|---|---|---|---|');
for (const e of stateEffects) {
  md.push(`| ${cell(e.kind)} ${cell(e.table)}${e.line ? ` @${e.line}` : ''} | ${cell(e.in_transition || '(none)')} | ${cell(e.on_insert.join('; ') || '(none)')} | ${cell(e.on_conflict.join('; ') || '(none)')} | ${cell(e.other_columns.join(', ') || '(none)')} |`);
}
md.push('');
md.push(`The derivation also compares each candidate row against a lower bound, computed by ${lowerBounds.cutoff_computed_by.join(', ') || '(nothing outside the derivation)'} from ${VALIDITY} = ${validitySecs} seconds. The bounds it applies:`);
md.push('');
for (const p of lowerBounds.predicates) md.push(`- \`${cell(p)} >= <cutoff>\``);
md.push('');
md.push(lowerBounds.written_by_any_statement
  ? 'At least one statement above writes a column one of these bounds compares, so a state can change both by a write and by the value of the cutoff moving.'
  : 'No statement above writes a column any of these bounds compares. The value each is compared to moves with the clock, so the state a row reports can change with no SQL statement running at all.');
md.push('');

md.push(`## 6. Column audit: ${ACCOUNT_TABLE}`);
md.push('');
md.push('Writers counts the distinct statements in section 4 that insert or update the column; migration');
md.push('writers counts data writes run by a later migration (section 9); readers counts the SQL reads in');
md.push('section 2 that name it.');
md.push('');
md.push('| column | definition | writers | migration writers | readers |');
md.push('|---|---|---|---|---|');
for (const c of tables[ACCOUNT_TABLE].columns) {
  const a = columnAudit.find((x) => x.column === c.name);
  md.push(`| ${cell(c.name)} | ${cell(c.definition)} | ${a.writers} | ${a.migration_writers} | ${a.readers} |`);
}
md.push('');
md.push(`Never written, by a transition or a migration: ${neverWritten.length ? neverWritten.join(', ') : '(none)'}.`);
md.push('');
md.push(`Never read by any state read: ${neverRead.length ? neverRead.join(', ') : '(none)'}.`);
md.push('');

md.push(`## 7. Paths that write ${ACCOUNT_TABLE}, the refusal function, and the constants`);
md.push('');
md.push(`Every production function that calls a transition writing ${ACCOUNT_TABLE}. For each: its registered route, whether any of its writes sets a column that decides the state (section 5), whether its body calls ${REFUSAL_FN}, the state readers it calls, and which of the constants below it references.`);
md.push('');
md.push('| path | route | via | sets a deciding column | calls the refusal function | state readers called | constants referenced |');
md.push('|---|---|---|---|---|---|---|');
for (const p of accountPaths) md.push(`| ${cell(p.fn)} (${cell(p.file)}:${p.line}) | ${cell(routeLabel(p.routes))} | ${cell(p.via.join(', '))} | ${p.writes_a_deciding_column ? 'yes' : 'no'} | ${p.calls_refusal_fn ? 'yes' : 'NO'} | ${cell(p.state_readers_called.join(', ') || '(none)')} | ${cell(p.constants_referenced.join(', ') || '(none)')} |`);
md.push('');
md.push(`${REFUSAL_FN} (${VERIFIER}:${trigger.line}); production callers: ${refusalCallers.map((c) => `${c.fn} (${c.file}:${c.line})`).join(', ') || 'none'}; return statements in its body: ${refusalReturns.map((r) => `\`${r}\``).join(', ')}:`);
md.push('');
md.push(code(refusalBody));
md.push('');
md.push('Public constants declared in the verifier and the resolver, and which of the paths above reference each:');
md.push('');
md.push('| constant | type | value | file | referenced by |');
md.push('|---|---|---|---|---|');
for (const c of constants) md.push(`| ${cell(c.name)} | ${cell(c.type)} | ${cell(c.value)} | ${cell(c.file)}:${c.line} | ${cell(c.referenced_by.join(', ') || '(none of them)')} |`);
md.push('');

md.push('## 8. Side-table writes made by the pipeline');
md.push('');
md.push('Side-table writes whose call site sits inside a transition or inside a production caller of one,');
md.push('with the literal argument at the call when there is one.');
md.push('');
if (pipelineSideWrites.length === 0) md.push('None found outside tests.');
for (const e of pipelineSideWrites) md.push(`- ${e.tables.join(', ')}: ${e.label === null ? '(no literal argument)' : e.label} via ${e.via}, from ${e.caller_fn || '(module level)'} (${e.file}:${e.line})`);
md.push('');

md.push('## 9. Tables');
md.push('');
md.push(`Parsed from ${SCHEMA}, with every ALTER and every data write on one of these tables in ${migrationFiles.length} later migration(s) applied.`);
md.push('');
for (const t of ANCHOR_TABLES) {
  md.push(`### ${t}`);
  md.push('');
  md.push('| column | definition | nullable | default |');
  md.push('|---|---|---|---|');
  for (const c of tables[t].columns) md.push(`| ${cell(c.name)} | ${cell(c.definition)} | ${c.nullable ? 'yes' : 'no'} | ${cell(c.default ?? '')} |`);
  md.push('');
  if (tables[t].indexes.length) { md.push('Indexes: ' + tables[t].indexes.map((i) => `${i.name} (${i.on})`).join('; ')); md.push(''); }
  md.push(tables[t].altered_by.length ? 'Altered by: ' + tables[t].altered_by.map((a) => `${a.migration} (${a.statement})`).join('; ') : 'Altered by later migrations: none.');
  md.push('');
  if (tables[t].data_writes.length) {
    md.push('Rows written by later migrations:');
    md.push('');
    for (const d of tables[t].data_writes) md.push(`- ${d.migration}: ${d.verb}${d.columns.length ? ` sets ${d.columns.join(', ')}` : ''} - \`${cell(d.statement)}\``);
    md.push('');
  } else {
    md.push('Rows written by later migrations: none.');
    md.push('');
  }
}

const jsonText = JSON.stringify(data, null, 2) + '\n';
const mdText = md.join('\n') + '\n';
// U+2013 and U+2014, built from code points so this file never carries either byte itself.
const DASHES = new RegExp('[' + String.fromCharCode(0x2013, 0x2014) + ']');
for (const [label, text] of [['json', jsonText], ['markdown', mdText]]) {
  const bad = text.split('\n').findIndex((l) => DASHES.test(l));
  if (bad >= 0) die(1, `LIFECYCLE RED: the ${label} output would carry an em or en dash at line ${bad + 1}; fix the quoted source, never the output`);
}
mkdirSync(path.dirname(OUT_JSON), { recursive: true });
mkdirSync(path.dirname(OUT_MD), { recursive: true });
writeFileSync(OUT_JSON, jsonText, 'utf8');
writeFileSync(OUT_MD, mdText, 'utf8');
console.log(`OK: lifecycle generated: ${rel(OUT_JSON)} + ${rel(OUT_MD)} (${data.counts.states} states, ${data.counts.transitions} transitions, ${data.counts.distinct_write_statements} distinct writes, ${data.counts.reader_fns} readers, ${data.counts.account_writing_paths} account-writing paths, ${data.counts.other_surfaces} other surfaces)`);
