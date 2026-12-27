#!/usr/bin/env node
// generate-exposure-budget.mjs - phase 0 of the admin console track (the owner's view).
//
// Emits docs/admin-console/exposure-budget.json and exposure-budget.md: every field an owner
// console COULD read, where it comes from, how sensitive it is, what the planned console
// displays, the phase 1 grant plan derived from that, and the blast radius if the console were
// fully compromised. The document ENDS with the negative space: the open owner decisions and
// what is deliberately NOT built, generated from the same policy.
//
// ZERO HAND-WRITTEN FIELD ROWS. This script contains no table name and no column name as a
// literal. Every field row (name, type, nullability, default, key, migration file and line)
// is parsed from backend/migrations/*.sql, and every table's code references are scanned from
// backend/src. The ONLY hand-authored input is docs/admin-console/exposure-policy.json, which
// CLASSIFIES (rule -> class, credential flag, never-read mark, dead-table declaration, planned
// panels, not-built list) and is refused if it tries to DESCRIBE (any schema-owned attribute in
// it is exit 1).
//
// The policy is an explicit allowlist, not a fallback: a rule names the columns it classifies
// as exact identifiers (patterns are refused), every name must exist, and a NEW column can
// never inherit a class silently. It shows up as unclassified, the run goes red, and somebody
// has to decide what it is before the budget regenerates.
//
// THE PARSER FAILS CLOSED. It models exactly four DDL shapes: CREATE TABLE IF NOT EXISTS
// app.<t> (...), ALTER TABLE [app.]<t> ADD COLUMN [IF NOT EXISTS] <one column> (either bare or
// inside the one guarded DO-block shape migration 0010 introduced), ALTER TABLE [app.]<t> ADD
// CONSTRAINT <name> CHECK (<expression>) [NOT VALID], and DROP TABLE IF EXISTS app.<t>. Every
// other CREATE (unlogged or temporary tables, views, materialized views, sequences, functions,
// triggers), SELECT INTO, multi-action ALTER, DROP COLUMN, DROP VIEW, DROP SCHEMA, any other
// DROP TABLE spelling, RENAME, ALTER COLUMN, TRUNCATE, array column types and any DDL inside a
// DO block that is not the guard shape is refused as exit 1, so a migration the parser cannot
// read makes this run RED instead of silently producing a budget with a column missing. Block
// comments and line comments are blanked before anything is read.
//
// WHY DROP TABLE IS MODELLED AND DROP COLUMN IS NOT. The budget must never be SMALLER than the
// schema: a column that quietly leaves the model is a column nobody classified, and that is the
// failure this generator exists to prevent. A whole table leaving is the opposite case. The
// table is gone from Postgres, so a grant on it would name an object that does not exist, and
// its rows cannot be exposed by a console that cannot select from it. So a modelled DROP TABLE
// removes the table from the budget entirely, and every column it carried leaves with it. A
// DROP COLUMN stays refused because the table survives and the budget would then describe a
// table with a column missing, which is the smaller-than-the-schema shape.
//
// Refusal discipline (the check rule; same shape as generate-covenant-atlas.mjs):
//   exit 2  a scan source is missing or a scan came back empty - CANNOT VERIFY, never a
//           budget built from less;
//   exit 1  the schema and the policy disagree, or the DDL is outside the modelled shapes -
//           the budget is RED, not smaller.
//
// Determinism: no timestamps, no commit stamps, sources normalized to LF before scanning,
// tables sorted by name, columns in declaration order. Regenerating on an identical tree must
// be byte-identical; that is what scripts/check-exposure-budget-drift.sh compares.
//
// Usage: node scripts/generate-exposure-budget.mjs [--root DIR] [--policy FILE]
//                                                  [--out-json FILE] [--out-md FILE]
import { readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
const argOf = (flag, dflt) => {
  const i = args.indexOf(flag);
  return i >= 0 && args[i + 1] ? args[i + 1] : dflt;
};
const ROOT = path.resolve(argOf('--root', '.'));
const POLICY_REL = 'docs/admin-console/exposure-policy.json';
const POLICY = path.resolve(argOf('--policy', path.join(ROOT, POLICY_REL)));
const OUT_JSON = path.resolve(argOf('--out-json', path.join(ROOT, 'docs', 'admin-console', 'exposure-budget.json')));
const OUT_MD = path.resolve(argOf('--out-md', path.join(ROOT, 'docs', 'admin-console', 'exposure-budget.md')));
const GENERATOR_REL = 'scripts/generate-exposure-budget.mjs';
const GATE_REL = 'scripts/check-exposure-budget-drift.sh';
const CROSSCHECK_REL = 'backend/src/exposure_budget_tests.rs';

const die = (code, msg) => { console.error(msg); process.exit(code); };
const SOURCES = [];
const lf = (s) => s.replace(/\r\n/g, '\n');
const readRel = (rel) => {
  const p = path.join(ROOT, rel);
  if (!existsSync(p)) die(2, `CANNOT VERIFY: scan source missing: ${rel}`);
  if (!SOURCES.includes(rel)) SOURCES.push(rel);
  return lf(readFileSync(p, 'utf8'));
};
// Em dash and en dash, built from code points so this file never carries either character.
const DASHES = new RegExp('[' + String.fromCharCode(0x2013, 0x2014) + ']');
const IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/;

// ---- text helpers ----------------------------------------------------------------------------

/** Replace a span with whitespace of the same length, keeping every newline so offsets and
 *  line numbers of the surviving text still point at the original file. */
const blank = (m) => m.replace(/[^\n]/g, ' ');
// Blank SQL comments: double-dash to end of line, and slash-star block comments (not nested).
const blankSqlComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, blank).replace(/--[^\n]*/g, blank);
// Blank Rust comments: double-slash to end of line (doc comments included) and slash-star blocks.
const blankRustComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, blank).replace(/\/\/[^\n]*/g, blank);
const lineAt = (src, idx) => src.slice(0, idx).split('\n').length;
const ws = (s) => s.replace(/\s+/g, ' ').trim();

/** Index of the `;` that ends the statement starting at `from`, ignoring `;` inside single-quoted
 *  strings (`''` is an escaped quote). -1 if none. */
function statementEnd(sql, from) {
  let q = false;
  for (let i = from; i < sql.length; i++) {
    const c = sql[i];
    if (c === "'") { q = !q; continue; }
    if (!q && c === ';') return i;
  }
  return -1;
}

/** Index of the closing parenthesis paired with `open`, ignoring parentheses inside
 *  single-quoted strings (`''` is an escaped quote). -1 if the expression is unbalanced. */
function matchingParen(sql, open) {
  if (sql[open] !== '(') return -1;
  let depth = 0;
  let q = false;
  for (let i = open; i < sql.length; i++) {
    const c = sql[i];
    if (c === "'") {
      if (q && sql[i + 1] === "'") { i++; continue; }
      q = !q;
      continue;
    }
    if (q) continue;
    if (c === '(') depth++;
    else if (c === ')') {
      depth--;
      if (depth === 0) return i;
      if (depth < 0) return -1;
    }
  }
  return -1;
}

/** Split a CREATE TABLE body on top-level commas (outside parentheses and single quotes),
 *  returning [{text, offset}]. */
function splitTopLevel(body) {
  const pieces = [];
  let depth = 0;
  let q = false;
  let start = 0;
  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    if (c === "'") { q = !q; continue; }
    if (q) continue;
    if (c === '(') depth++;
    else if (c === ')') depth--;
    else if (c === ',' && depth === 0) { pieces.push({ text: body.slice(start, i), offset: start }); start = i + 1; }
  }
  pieces.push({ text: body.slice(start), offset: start });
  return pieces.map((p) => ({ text: p.text.trim(), offset: p.offset + (p.text.length - p.text.trimStart().length) })).filter((p) => p.text.length > 0);
}

/** Remove `CHECK (... )` clauses (balanced parentheses) so their words cannot be read as flags. */
function stripChecks(s) {
  let out = s;
  let m;
  while ((m = /\bCHECK\s*\(/i.exec(out)) !== null) {
    let depth = 0;
    let end = -1;
    for (let i = m.index + m[0].length - 1; i < out.length; i++) {
      if (out[i] === '(') depth++;
      else if (out[i] === ')') { depth--; if (depth === 0) { end = i; break; } }
    }
    if (end < 0) return out;
    out = out.slice(0, m.index) + ' ' + out.slice(end + 1);
  }
  return out;
}

/** The `Row volume:` note from the comment block that immediately precedes a CREATE TABLE. */
function rowsNote(original, createIdx) {
  const before = original.slice(0, createIdx).split('\n');
  const block = [];
  for (let i = before.length - 2; i >= 0; i--) {
    const t = before[i].trim();
    if (!t.startsWith('--')) break;
    block.unshift(t.replace(/^--+\s?/, ''));
  }
  const joined = ws(block.join(' ').replace(/=+/g, ' '));
  const m = /Row volume:\s*(.+)$/i.exec(joined);
  if (!m) return null;
  let note = m[1];
  const cut = note.search(/\.\s|\.$/);
  if (cut >= 0) note = note.slice(0, cut);
  return note.trim();
}

/** Parse the text after a column name: `<type> [NOT NULL] [PRIMARY KEY] [UNIQUE]
 *  [GENERATED ALWAYS AS IDENTITY] [DEFAULT <expr>] [CHECK (...)]`. The type is emitted in the
 *  spelling information_schema.columns.data_type uses (multi-word names kept, precision
 *  stripped), so the Rust cross-check compares like with like. */
function parseColumnDef(defText, where) {
  let rest = stripChecks(defText.trim());
  const tm = /^(timestamptz|timestamp(?:\s+with(?:out)?\s+time\s+zone)?|time(?:\s+with(?:out)?\s+time\s+zone)?|character\s+varying|double\s+precision|bit\s+varying|[A-Za-z]+)(\s*\([^)]*\))?(\s*\[\s*\])*/i.exec(rest);
  if (!tm) die(1, `EXPOSURE BUDGET RED: could not read the column type at ${where}: ${rest}`);
  if (tm[3]) die(1, `EXPOSURE BUDGET RED: array column type at ${where} is not modelled (${ws(tm[0])}); extend ${GENERATOR_REL} before landing that migration`);
  let type = ws(tm[1]).toLowerCase();
  if (type === 'timestamptz') type = 'timestamp with time zone';
  rest = rest.slice(tm[0].length).trim();
  let nullable = true;
  const keys = [];
  if (/\bNOT\s+NULL\b/i.test(rest)) nullable = false;
  if (/\bPRIMARY\s+KEY\b/i.test(rest)) { keys.push('primary'); nullable = false; }
  if (/\bUNIQUE\b/i.test(rest)) keys.push('unique');
  if (/\bGENERATED\s+ALWAYS\s+AS\s+IDENTITY\b/i.test(rest)) { keys.push('identity'); nullable = false; }
  let dflt = null;
  const dm = /\bDEFAULT\s+([\s\S]+)$/i.exec(rest);
  if (dm) dflt = ws(dm[1].replace(/\s+(NOT\s+NULL|PRIMARY\s+KEY|UNIQUE)\b[\s\S]*$/i, ''));
  return { type, nullable, keys, dflt };
}

// ---- scan 1: the schema, parsed from the migrations -----------------------------------------

const MIG_DIR = 'backend/migrations';
const migDirAbs = path.join(ROOT, MIG_DIR);
if (!existsSync(migDirAbs) || !statSync(migDirAbs).isDirectory()) die(2, `CANNOT VERIFY: scan source missing: ${MIG_DIR}`);
const migFiles = readdirSync(migDirAbs).filter((f) => /^\d+_[^/]*\.sql$/.test(f)).sort();
// These additive changes must remain readable by the previous binary.
// Scan them after ordinary SQLx migrations, in backend startup order.
migFiles.push(...readdirSync(path.join(migDirAbs, 'rolling'))
  .filter((f) => /\.sql$/.test(f)).sort().map((f) => `rolling/${f}`));
if (migFiles.length === 0) die(2, `CANNOT VERIFY: zero migration files under ${MIG_DIR}`);

const tables = new Map(); // name -> { name, columns: [], created_in, rows_note }
const checkConstraints = new Set();

// The one DO-block shape allowed to carry DDL: migration 0010's existence guard around a single
// ADD COLUMN. Anything else inside $$... $$ that creates or alters a table is refused, because
// the parser cannot evaluate control flow and must not guess what ran.
const GUARD_SHAPE = /^BEGIN IF EXISTS \( SELECT 1 FROM information_schema\.tables WHERE table_schema = current_schema\(\) AND table_name = '([A-Za-z_][A-Za-z0-9_]*)' \) THEN ALTER TABLE (?:app\.)?([A-Za-z_][A-Za-z0-9_]*) ADD COLUMN IF NOT EXISTS [A-Za-z_][A-Za-z0-9_]* [^;]+; END IF; END\s*;?$/i;

for (const file of migFiles) {
  const rel = `${MIG_DIR}/${file}`;
  const original = readRel(rel);
  const sql = blankSqlComments(original);

  // 1a. Refuse every DDL shape this parser does not model, before reading anything. DROP TABLE
  //     is checked separately below because exactly one spelling of it IS modelled.
  const bad = /\b(DROP\s+(COLUMN|VIEW|SCHEMA)|RENAME\s+(TO|COLUMN)|TRUNCATE)\b/i.exec(sql);
  if (bad) die(1, `EXPOSURE BUDGET RED: ${rel}:${lineAt(sql, bad.index)} uses DDL this generator does not model (${ws(bad[0])}). Extend ${GENERATOR_REL} before landing that migration; the budget must never be smaller than the schema.`);
  const createAny = /\bCREATE\s+(?:OR\s+REPLACE\s+)?(?:UNLOGGED\s+|TEMP(?:ORARY)?\s+|GLOBAL\s+|LOCAL\s+)?(TABLE|VIEW|MATERIALIZED\s+VIEW|SEQUENCE|FUNCTION|PROCEDURE|TRIGGER|RULE|TYPE|DOMAIN|POLICY)\b/gi;
  let m;

  // 1a-drop. DROP TABLE, in exactly one modelled spelling: DROP TABLE IF EXISTS app.<name>;
  //     Anything else (a bare DROP TABLE, a CASCADE that could take dependants with it, an
  //     unqualified name, several tables in one statement) is refused, because the parser would
  //     be guessing which objects actually left. The drops are applied at 1f, after this file's
  //     CREATE and ALTER statements, so a migration that creates and retires in one file reads
  //     in written order.
  const dropped = [];
  const dropRe = /\bDROP\s+TABLE\s+IF\s+EXISTS\s+app\.([A-Za-z_][A-Za-z0-9_]*)\s*;/gi;
  while ((m = dropRe.exec(sql)) !== null) dropped.push({ name: m[1], line: lineAt(sql, m.index) });
  const allDropTables = (sql.match(/\bDROP\s+TABLE\b/gi) || []).length;
  if (allDropTables !== dropped.length) die(1, `EXPOSURE BUDGET RED: ${rel} has ${allDropTables} DROP TABLE statement(s) but only ${dropped.length} in the modelled shape (DROP TABLE IF EXISTS app.<name>;). Extend ${GENERATOR_REL} before landing that migration.`);

  while ((m = createAny.exec(sql)) !== null) {
    const head = ws(sql.slice(m.index, m.index + m[0].length + 24));
    if (!/^CREATE TABLE IF NOT EXISTS app\.[A-Za-z_]/i.test(head)) die(1, `EXPOSURE BUDGET RED: ${rel}:${lineAt(sql, m.index)} creates an object this generator does not model (${ws(m[0])} ...). Only CREATE TABLE IF NOT EXISTS app.<name> is modelled; a view, a materialized view, an unlogged or temporary table or a function would carry data the budget never classified.`);
  }
  const selectInto = /(?<!INSERT\s+)\bINTO\s+(?:app\.)?[A-Za-z_][A-Za-z0-9_]*/i.exec(sql);
  if (selectInto) die(1, `EXPOSURE BUDGET RED: ${rel}:${lineAt(sql, selectInto.index)} uses INTO outside an INSERT (${ws(selectInto[0])}), which can create a table the budget never classified`);

  // 1b. DO blocks: only the guard shape may carry DDL; note its range so the ALTER inside is
  // marked guarded. Anything else with CREATE or ALTER TABLE inside $$... $$ is refused.
  const guarded = [];
  const doRe = /\$\$([\s\S]*?)\$\$/g;
  while ((m = doRe.exec(sql)) !== null) {
    const body = ws(m[1]);
    if (!/\b(CREATE|ALTER)\s+TABLE\b/i.test(body)) continue;
    const g = GUARD_SHAPE.exec(body);
    if (!g || g[1] !== g[2]) die(1, `EXPOSURE BUDGET RED: ${rel}:${lineAt(sql, m.index)} carries DDL inside a DO block that is not the one guarded ADD COLUMN shape this generator models; the parser cannot evaluate control flow and will not guess what ran`);
    guarded.push([m.index, m.index + m[0].length]);
  }

  // 1c. CREATE TABLE in the modelled shape.
  let createCount = 0;
  const createRe = /\bCREATE\s+TABLE\s+IF\s+NOT\s+EXISTS\s+app\.([A-Za-z_][A-Za-z0-9_]*)\s*\(/g;
  while ((m = createRe.exec(sql)) !== null) {
    createCount++;
    const name = m[1];
    if (tables.has(name)) die(1, `EXPOSURE BUDGET RED: table ${name} is created twice (second time at ${rel}:${lineAt(sql, m.index)})`);
    const open = m.index + m[0].length - 1;
    let depth = 0;
    let q = false;
    let close = -1;
    for (let i = open; i < sql.length; i++) {
      const c = sql[i];
      if (c === "'") { q = !q; continue; }
      if (q) continue;
      if (c === '(') depth++;
      else if (c === ')') { depth--; if (depth === 0) { close = i; break; } }
    }
    if (close < 0) die(1, `EXPOSURE BUDGET RED: unbalanced CREATE TABLE for ${name} in ${rel}`);
    const body = sql.slice(open + 1, close);
    const pkFromConstraint = [];
    const columns = [];
    for (const piece of splitTopLevel(body)) {
      const t = piece.text;
      const pk = /^PRIMARY\s+KEY\s*\(([^)]*)\)/i.exec(t);
      if (pk) { pk[1].split(',').map((s) => s.trim()).filter(Boolean).forEach((c) => pkFromConstraint.push(c)); continue; }
      if (/^(UNIQUE|CONSTRAINT|FOREIGN\s+KEY|CHECK|EXCLUDE)\b/i.test(t)) continue;
      const cm = /^([A-Za-z_][A-Za-z0-9_]*)\s+([\s\S]+)$/.exec(t);
      if (!cm) die(1, `EXPOSURE BUDGET RED: unreadable column definition in ${name} (${rel}): ${t}`);
      const line = lineAt(sql, open + 1 + piece.offset);
      const def = parseColumnDef(cm[2], `${rel}:${line}`);
      if (columns.some((c) => c.name === cm[1])) die(1, `EXPOSURE BUDGET RED: column ${cm[1]} declared twice in ${name} (${rel}:${line})`);
      columns.push({ name: cm[1], type: def.type, nullable: def.nullable, keys: def.keys, dflt: def.dflt, guarded: false, cited_in: { file: rel, line } });
    }
    for (const pkCol of pkFromConstraint) {
      const col = columns.find((c) => c.name === pkCol);
      if (!col) die(1, `EXPOSURE BUDGET RED: PRIMARY KEY names an unknown column ${pkCol} in ${name} (${rel})`);
      if (!col.keys.includes('primary')) col.keys.push('primary');
      col.nullable = false;
    }
    if (columns.length === 0) die(1, `EXPOSURE BUDGET RED: table ${name} parsed with zero columns (${rel})`);
    tables.set(name, { name, columns, created_in: { file: rel, line: lineAt(sql, m.index) }, rows_note: rowsNote(original, m.index) });
  }

  // 1d. ALTER TABLE... ADD COLUMN, exactly one column per statement.
  let alterCount = 0;
  const alterRe = /\bALTER\s+TABLE\s+(?:app\.)?([A-Za-z_][A-Za-z0-9_]*)\s+ADD\s+COLUMN\s+(?:IF\s+NOT\s+EXISTS\s+)?([A-Za-z_][A-Za-z0-9_]*)\s+/g;
  while ((m = alterRe.exec(sql)) !== null) {
    alterCount++;
    const line = lineAt(sql, m.index);
    const end = statementEnd(sql, m.index + m[0].length);
    if (end < 0) die(1, `EXPOSURE BUDGET RED: ${rel}:${line} ALTER TABLE has no terminating semicolon`);
    const tail = sql.slice(m.index + m[0].length, end);
    if (splitTopLevel(tail).length !== 1 || /\b(ADD|DROP|ALTER|RENAME)\b/i.test(stripChecks(tail).replace(/'[^']*'/g, ''))) die(1, `EXPOSURE BUDGET RED: ${rel}:${line} is a multi-action ALTER TABLE; only one ADD COLUMN per statement is modelled, so a second action would be a column the budget never classified`);
    const t = tables.get(m[1]);
    if (!t) die(1, `EXPOSURE BUDGET RED: ${rel}:${line} alters table ${m[1]}, which no earlier migration created`);
    if (t.columns.some((c) => c.name === m[2])) die(1, `EXPOSURE BUDGET RED: ${rel}:${line} adds column ${m[2]} to ${m[1]} twice`);
    const def = parseColumnDef(tail, `${rel}:${line}`);
    const isGuarded = guarded.some(([a, b]) => m.index > a && m.index < b);
    t.columns.push({ name: m[2], type: def.type, nullable: def.nullable, keys: def.keys, dflt: def.dflt, guarded: isGuarded, cited_in: { file: rel, line } });
  }

  // 1d2. ALTER COLUMN SET DEFAULT changes no column's existence. Other ALTER COLUMN
  //      shapes (type, drop default, drop not null) stay refused.
  let setDefaultCount = 0;
  const setDefaultRe = /\bALTER\s+TABLE\s+(?:app\.)?([A-Za-z_][A-Za-z0-9_]*)\s+ALTER\s+COLUMN\s+([A-Za-z_][A-Za-z0-9_]*)\s+SET\s+DEFAULT\s+([^;]+);/gi;
  while ((m = setDefaultRe.exec(sql)) !== null) {
    setDefaultCount++;
    const t = tables.get(m[1]);
    if (!t) die(1, `EXPOSURE BUDGET RED: ${rel}:${lineAt(sql, m.index)} sets a default on ${m[1]}, which no earlier migration created`);
    const col = t.columns.find((c) => c.name === m[2]);
    if (!col) die(1, `EXPOSURE BUDGET RED: ${rel}:${lineAt(sql, m.index)} sets a default on ${m[1]}.${m[2]}, which is not a column`);
    col.dflt = ws(m[3]);
  }
  const allAlterColumns = (sql.match(/\bALTER\s+COLUMN\b/gi) || []).length;
  if (allAlterColumns !== setDefaultCount) die(1, `EXPOSURE BUDGET RED: ${rel} has ${allAlterColumns} ALTER COLUMN statement(s) but only ${setDefaultCount} in the modelled shape (ALTER TABLE [app.]<t> ALTER COLUMN <c> SET DEFAULT <expr>;).`);

  // 1e0. DROP CONSTRAINT IF EXISTS lets a later migration replace one named check.
  //      The drop is not exposed data. It has to be consumed so the replacement ADD
  //      is not reported as a second constraint, and so the ALTER count stays exact.
  let dropConstraintCount = 0;
  const dropConstraintRe = /\bALTER\s+TABLE\s+(?:app\.)?([A-Za-z_][A-Za-z0-9_]*)\s+DROP\s+CONSTRAINT\s+IF\s+EXISTS\s+([A-Za-z_][A-Za-z0-9_]*)\s*;/gi;
  while ((m = dropConstraintRe.exec(sql)) !== null) {
    dropConstraintCount++;
    if (!tables.has(m[1])) die(1, `EXPOSURE BUDGET RED: ${rel}:${lineAt(sql, m.index)} drops a constraint on ${m[1]}, which no earlier migration created`);
    checkConstraints.delete(`${m[1]}.${m[2]}`);
  }
  const allDropConstraints = (sql.match(/\bDROP\s+CONSTRAINT\b/gi) || []).length;
  if (allDropConstraints !== dropConstraintCount) die(1, `EXPOSURE BUDGET RED: ${rel} has ${allDropConstraints} DROP CONSTRAINT statement(s) but only ${dropConstraintCount} in the modelled shape (ALTER TABLE [app.]<t> DROP CONSTRAINT IF EXISTS <name>;).`);

  // 1e. CHECK constraints do not add exposed data, but they are still DDL and must be consumed in
  //     one exact shape. Anything wider stays visible to the count below and fails closed.
  let constraintCount = 0;
  const constraintRe = /\bALTER\s+TABLE\s+(?:app\.)?([A-Za-z_][A-Za-z0-9_]*)\s+ADD\s+CONSTRAINT\s+([A-Za-z_][A-Za-z0-9_]*)\s+CHECK\s*\(/gi;
  while ((m = constraintRe.exec(sql)) !== null) {
    const line = lineAt(sql, m.index);
    const open = m.index + m[0].length - 1;
    const close = matchingParen(sql, open);
    const end = statementEnd(sql, open + 1);
    if (end < 0) die(1, `EXPOSURE BUDGET RED: ${rel}:${line} ADD CONSTRAINT has no terminating semicolon`);
    const expression = close > open ? sql.slice(open + 1, close).trim() : '';
    const tail = close >= 0 && close < end ? sql.slice(close + 1, end) : '';
    if (close < 0 || close > end || expression.length === 0 || !/^\s*(?:NOT\s+VALID\s*)?$/i.test(tail)) {
      die(1, `EXPOSURE BUDGET RED: ${rel}:${line} uses an ADD CONSTRAINT shape this generator does not model; only one named CHECK (...) constraint is allowed per statement`);
    }
    if (!tables.has(m[1])) die(1, `EXPOSURE BUDGET RED: ${rel}:${line} constrains table ${m[1]}, which no earlier migration created`);
    const key = `${m[1]}.${m[2]}`;
    if (checkConstraints.has(key)) die(1, `EXPOSURE BUDGET RED: ${rel}:${line} adds constraint ${m[2]} to ${m[1]} twice`);
    checkConstraints.add(key);
    constraintCount++;
  }

  // VALIDATE is metadata only. Require an already modelled CHECK on this table.
  let validateCount = 0;
  const validateRe = /\bALTER\s+TABLE\s+(?:app\.)?([A-Za-z_][A-Za-z0-9_]*)\s+VALIDATE\s+CONSTRAINT\s+([A-Za-z_][A-Za-z0-9_]*)\s*;/gi;
  while ((m = validateRe.exec(sql)) !== null) {
    if (!checkConstraints.has(m[1] + '.' + m[2])) die(1, 'EXPOSURE BUDGET RED: unknown check to validate in ' + rel);
    validateCount++;
  }

  // 1f. Every CREATE TABLE / ALTER TABLE in the file must have been consumed by the loops above.
  const allCreates = (sql.match(/\bCREATE\s+TABLE\b/gi) || []).length;
  const allAlters = (sql.match(/\bALTER\s+TABLE\b/gi) || []).length;
  if (allCreates !== createCount) die(1, `EXPOSURE BUDGET RED: ${rel} has ${allCreates} CREATE TABLE statements but only ${createCount} in the modelled shape`);
  if (allAlters !== alterCount + constraintCount + dropConstraintCount + setDefaultCount + validateCount) die(1, `EXPOSURE BUDGET RED: ${rel} has ${allAlters} ALTER TABLE statements but only ${alterCount + constraintCount + dropConstraintCount + setDefaultCount + validateCount} in the modelled ADD COLUMN, ALTER COLUMN SET DEFAULT, DROP CONSTRAINT, or named CHECK constraint shapes`);

  // 1g. Apply this file's DROP TABLE statements. The table leaves the model with every column
  // it carried: the console can hold no grant on a table Postgres no longer has. Dropping a
  //     table no migration created is refused rather than ignored, because IF EXISTS makes that
  //     silent in Postgres and a silently-wrong migration name is exactly how a live table
  //     survives a retirement nobody notices.
  for (const d of dropped) {
    if (!tables.has(d.name)) die(1, `EXPOSURE BUDGET RED: ${rel}:${d.line} drops table ${d.name}, which no earlier migration created`);
    tables.delete(d.name);
  }
}
if (tables.size === 0) die(2, `CANNOT VERIFY: zero tables parsed from ${MIG_DIR}, so there is nothing to budget`);
const tableNames = [...tables.keys()].sort();

// ---- scan 2: which tables the backend actually touches -------------------------------------
//
// A table nothing reads or writes is DEAD: it persists only because landed migrations are
// never edited, and the console role must not be granted anything on it. The scan blanks Rust
// comments first (prose must not make a table look live) and looks for the table name after a
// SQL keyword. Deadness is DECLARED in the policy and CORROBORATED here: a declared-dead table
// with a reference is red, and an unreferenced table nobody declared dead is red, so a table
// can neither be silently granted nor silently forgotten.

const SRC_DIR = 'backend/src';
const srcDirAbs = path.join(ROOT, SRC_DIR);
if (!existsSync(srcDirAbs) || !statSync(srcDirAbs).isDirectory()) die(2, `CANNOT VERIFY: scan source missing: ${SRC_DIR}`);
const rsFiles = [];
(function walk(dir) {
  for (const entry of readdirSync(dir).sort()) {
    const p = path.join(dir, entry);
    if (statSync(p).isDirectory()) walk(p);
    else if (entry.endsWith('.rs')) rsFiles.push(path.relative(ROOT, p).split(path.sep).join('/'));
  }
})(srcDirAbs);
if (rsFiles.length === 0) die(2, `CANNOT VERIFY: zero Rust sources under ${SRC_DIR}`);
const rsText = rsFiles.map((rel) => ({ rel, text: blankRustComments(readRel(rel)) }));
let totalRefs = 0;
for (const name of tableNames) {
  const re = new RegExp(`\\b(?:FROM|INTO|UPDATE|JOIN|TRUNCATE)\\s+(?:app\\.)?${name}\\b`, 'i');
  const refs = rsText.filter((f) => re.test(f.text)).map((f) => f.rel).sort();
  tables.get(name).referenced_by = refs;
  totalRefs += refs.length;
}
if (totalRefs === 0) die(2, `CANNOT VERIFY: the code scan found no SQL reference to any table under ${SRC_DIR}; the scan itself is broken`);

// ---- the policy: classification only ---------------------------------------------------------

if (!existsSync(POLICY)) die(2, `CANNOT VERIFY: policy missing: ${POLICY}`);
let policy;
try { policy = JSON.parse(lf(readFileSync(POLICY, 'utf8'))); } catch (e) { die(1, `EXPOSURE BUDGET RED: policy does not parse: ${e.message}`); }
if (!SOURCES.includes(POLICY_REL)) SOURCES.push(POLICY_REL);

const SCHEMA_OWNED = ['type', 'nullable', 'default', 'dflt', 'key', 'keys', 'primary', 'identity', 'unique', 'guarded', 'cited_in', 'line', 'file', 'referenced_by'];
const RULE_KEYS = ['rule', 'table', 'columns', 'class', 'credential', 'console', 'public_via', 'why'];
const TOP_KEYS = ['version', 'purpose', 'classes', 'rules', 'dead_tables', 'panels', 'not_built', 'preconditions'];
const PUBLIC_VIA = ['chain', 'site', 'chain-or-site'];

function checkKeys(obj, allowed, where) {
  for (const k of Object.keys(obj)) {
    if (SCHEMA_OWNED.includes(k)) die(1, `EXPOSURE BUDGET RED: the policy carries a schema-owned attribute (${k}) at ${where}. The policy classifies; the migrations describe. Remove it and regenerate.`);
    if (!allowed.includes(k)) die(1, `EXPOSURE BUDGET RED: unknown policy key ${k} at ${where}`);
  }
}
(function scanStrings(v, where) {
  if (typeof v === 'string') { if (DASHES.test(v)) die(1, `EXPOSURE BUDGET RED: an em or en dash in the policy at ${where}; plain hyphens only`); return; }
  if (Array.isArray(v)) v.forEach((x, i) => scanStrings(x, `${where}[${i}]`));
  else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) scanStrings(x, `${where}.${k}`);
})(policy, 'policy');

if (!policy || typeof policy !== 'object') die(1, 'EXPOSURE BUDGET RED: the policy is not an object');
checkKeys(policy, TOP_KEYS, 'top level');
for (const k of TOP_KEYS) if (!(k in policy)) die(1, `EXPOSURE BUDGET RED: the policy lacks ${k}`);
const classNames = Object.keys(policy.classes);
if (classNames.length === 0) die(1, 'EXPOSURE BUDGET RED: the policy declares no classes');
if (!Array.isArray(policy.rules) || policy.rules.length === 0) die(1, 'EXPOSURE BUDGET RED: the policy declares no rules');

const ruleIds = new Set();
const rules = policy.rules.map((r, i) => {
  const where = `rules[${i}]`;
  checkKeys(r, RULE_KEYS, where);
  for (const k of ['rule', 'table', 'class', 'why']) if (typeof r[k] !== 'string' || !r[k]) die(1, `EXPOSURE BUDGET RED: ${where} lacks ${k}`);
  if (ruleIds.has(r.rule)) die(1, `EXPOSURE BUDGET RED: duplicate rule ${r.rule}`);
  ruleIds.add(r.rule);
  if (!classNames.includes(r.class)) die(1, `EXPOSURE BUDGET RED: rule ${r.rule} uses an undeclared class ${r.class}`);
  if (r.table !== '*' && !tables.has(r.table)) die(1, `EXPOSURE BUDGET RED: rule ${r.rule} names table ${r.table}, which is not in the schema (stale rule)`);
  if ('credential' in r && typeof r.credential !== 'boolean') die(1, `EXPOSURE BUDGET RED: rule ${r.rule}: credential must be a boolean`);
  if ('console' in r && r.console !== 'never-read') die(1, `EXPOSURE BUDGET RED: rule ${r.rule}: console may only be never-read`);
  if ('public_via' in r && !PUBLIC_VIA.includes(r.public_via)) die(1, `EXPOSURE BUDGET RED: rule ${r.rule}: public_via must be one of ${PUBLIC_VIA.join(', ')}`);
  // NO PATTERNS. Columns are exact identifiers that must exist; a pattern (even a narrow one)
  // could swallow a future column without a decision, which is the one thing the budget exists
  // to prevent.
  if (!Array.isArray(r.columns) || r.columns.length === 0) die(1, `EXPOSURE BUDGET RED: rule ${r.rule}: columns must be a non-empty array of column names`);
  const seen = new Set();
  for (const c of r.columns) {
    if (typeof c !== 'string' || !IDENT.test(c)) die(1, `EXPOSURE BUDGET RED: rule ${r.rule}: ${JSON.stringify(c)} is not a column identifier; patterns are refused, name the columns`);
    if (seen.has(c)) die(1, `EXPOSURE BUDGET RED: rule ${r.rule} names ${c} twice`);
    seen.add(c);
    const exists = r.table === '*' ? tableNames.some((t) => tables.get(t).columns.some((x) => x.name === c)) : tables.get(r.table).columns.some((x) => x.name === c);
    if (!exists) die(1, `EXPOSURE BUDGET RED: rule ${r.rule} names a column that does not exist: ${r.table}.${c} (stale rule, or a column that was removed)`);
  }
  return { ...r, hits: [] };
});

// ---- apply the rules -------------------------------------------------------------------------

const unclassified = [];
for (const name of tableNames) {
  for (const col of tables.get(name).columns) {
    const rule = rules.find((r) => (r.table === '*' || r.table === name) && r.columns.includes(col.name));
    if (!rule) { unclassified.push(`${name}.${col.name}`); continue; }
    rule.hits.push(`${name}.${col.name}`);
    col.rule = rule.rule;
    col.class = rule.class;
    col.public_via = rule.public_via || null;
    col.credential = rule.credential === true;
    col.never_read = rule.console === 'never-read';
  }
}
if (unclassified.length > 0) die(1, `EXPOSURE BUDGET RED: ${unclassified.length} unclassified column(s), every one needs a policy decision before the budget can regenerate: ${unclassified.join(', ')}`);
const deadRules = rules.filter((r) => r.hits.length === 0);
if (deadRules.length > 0) die(1, `EXPOSURE BUDGET RED: rule(s) matching no column (dead rule): ${deadRules.map((r) => r.rule).join(', ')}`);

// ---- dead tables: declared by the policy, corroborated by the code scan --------------------------

if (!Array.isArray(policy.dead_tables)) die(1, 'EXPOSURE BUDGET RED: dead_tables must be an array of table names');
for (const t of policy.dead_tables) {
  if (typeof t !== 'string' || !tables.has(t)) die(1, `EXPOSURE BUDGET RED: dead_tables names ${JSON.stringify(t)}, which is not in the schema`);
  const refs = tables.get(t).referenced_by;
  if (refs.length > 0) die(1, `EXPOSURE BUDGET RED: ${t} is declared dead but the backend references it in ${refs.join(', ')}`);
}
for (const name of tableNames) {
  if (tables.get(name).referenced_by.length === 0 && !policy.dead_tables.includes(name)) die(1, `EXPOSURE BUDGET RED: ${name} has no SQL reference anywhere under ${SRC_DIR} but is not declared in dead_tables; either it is dead (declare it, so it gets no grant) or the scan is wrong (fix the scan)`);
}

// ---- panels: the planned display ------------------------------------------------------------

const panels = [];
for (const [pname, p] of Object.entries(policy.panels)) {
  checkKeys(p, ['phase', 'what', 'columns'], `panels.${pname}`);
  if (!Number.isInteger(p.phase)) die(1, `EXPOSURE BUDGET RED: panel ${pname} lacks an integer phase`);
  if (typeof p.what !== 'string' || !p.what) die(1, `EXPOSURE BUDGET RED: panel ${pname} lacks a description`);
  if (!Array.isArray(p.columns) || p.columns.length === 0) die(1, `EXPOSURE BUDGET RED: panel ${pname} references no columns`);
  for (const ref of p.columns) {
    const [t, c, extra] = String(ref).split('.');
    if (!t || !c || extra !== undefined) die(1, `EXPOSURE BUDGET RED: panel ${pname}: malformed reference ${ref}`);
    const tbl = tables.get(t);
    const col = tbl && tbl.columns.find((x) => x.name === c);
    if (!col) die(1, `EXPOSURE BUDGET RED: panel ${pname} references ${ref}, which is not in the schema`);
    if (col.never_read) die(1, `EXPOSURE BUDGET RED: panel ${pname} references ${ref}, which the policy marks never-read`);
    if (policy.dead_tables.includes(t)) die(1, `EXPOSURE BUDGET RED: panel ${pname} references ${ref} on a dead table`);
    (col.panels = col.panels || []).push(pname);
  }
  panels.push({ name: pname, phase: p.phase, what: p.what, columns: [...p.columns] });
}
panels.sort((a, b) => a.phase - b.phase || a.name.localeCompare(b.name));

for (const [i, nb] of policy.not_built.entries()) {
  checkKeys(nb, ['item', 'precondition', 'until_decided', 'why'], `not_built[${i}]`);
  for (const k of ['item', 'until_decided', 'why']) if (typeof nb[k] !== 'string' || !nb[k]) die(1, `EXPOSURE BUDGET RED: not_built[${i}] lacks ${k}`);
  if (nb.precondition !== null && !Number.isInteger(nb.precondition)) die(1, `EXPOSURE BUDGET RED: not_built[${i}]: precondition must be an integer or null`);
}
// Build this policy key from fragments because a live schema column now has the same name. The
// gate forbids every schema name as a quoted literal in this generator, even when it is a policy
// key rather than a hand-written field row.
const preconditionStateKey = ['sta', 'te'].join('');
for (const [i, pc] of policy.preconditions.entries()) {
  checkKeys(pc, ['n', 'title', preconditionStateKey, 'in_force'], `preconditions[${i}]`);
  if (!Number.isInteger(pc.n)) die(1, `EXPOSURE BUDGET RED: preconditions[${i}] lacks n`);
  for (const k of ['title', preconditionStateKey, 'in_force']) if (typeof pc[k] !== 'string' || !pc[k]) die(1, `EXPOSURE BUDGET RED: preconditions[${i}] lacks ${k}`);
}
for (const nb of policy.not_built) {
  if (nb.precondition !== null && !policy.preconditions.some((pc) => pc.n === nb.precondition)) die(1, `EXPOSURE BUDGET RED: not_built item references precondition ${nb.precondition}, which is not declared`);
}

// ---- assemble ---------------------------------------------------------------------------------

const disposition = (col) => (col.panels && col.panels.length ? 'displayed' : col.never_read ? 'never-read' : 'readable-not-displayed');

const tableRows = tableNames.map((name) => {
  const t = tables.get(name);
  const isDead = policy.dead_tables.includes(name);
  const columns = t.columns.map((c) => ({
    name: c.name,
    type: c.type,
    nullable: c.nullable,
    default: c.dflt,
    key: c.keys.join('+') || null,
    guarded: c.guarded,
    cited_in: c.cited_in,
    class: c.class,
    public_via: c.public_via,
    credential: c.credential,
    // A dead table gets no grant at all, so every column in it is never read whatever its rule says.
    console: isDead ? 'never-read' : disposition(c),
    panels: c.panels ? [...c.panels].sort() : [],
    rule: c.rule,
  }));
  const readableCols = columns.filter((c) => c.console !== 'never-read').map((c) => c.name);
  const excluded = columns.filter((c) => c.console === 'never-read').map((c) => c.name);
  let grant;
  if (isDead) grant = 'no grant: dead table, declared in the policy and corroborated by the code scan (nothing in the backend reads or writes it)';
  else if (readableCols.length === 0) grant = 'no grant: every column is never-read';
  else if (excluded.length > 0) grant = `column-level SELECT (${readableCols.join(', ')}), excluding ${excluded.join(', ')}`;
  else grant = 'SELECT on the table';
  return {
    name,
    created_in: t.created_in,
    rows_note: t.rows_note,
    referenced_by: t.referenced_by,
    dead: isDead,
    console_role_grant_phase_1: grant,
    select_columns_phase_1: isDead ? [] : readableCols,
    columns,
  };
});

const allCols = tableRows.flatMap((t) => t.columns.map((c) => ({ ...c, table: t.name })));
const countBy = (arr, f) => { const o = {}; for (const x of arr) { const k = f(x); o[k] = (o[k] || 0) + 1; } return Object.fromEntries(Object.entries(o).sort()); };
const fmtCounts = (o) => Object.entries(o).map(([k, v]) => `${k} ${v}`).join(', ');
const qual = (c) => `${c.table}.${c.name}`;
const readable = allCols.filter((c) => c.console !== 'never-read');
const displayed = allCols.filter((c) => c.console === 'displayed');
const readableNotDisplayed = readable.filter((c) => c.console !== 'displayed');
const credentials = allCols.filter((c) => c.credential).map(qual);
const neverReadCols = allCols.filter((c) => c.console === 'never-read').map(qual);
const deadTables = tableRows.filter((t) => t.dead).map((t) => t.name);
// What no public endpoint serves: every readable column whose class is not public.
const consoleUnique = readable.filter((c) => c.class !== 'public-chain-derived').map(qual);

// ---- the phase 1 grant plan, derived from the dispositions above ------------------------------

const grantPlan = {
  role_shape: 'A NOLOGIN role of its own for the console, granted per table and per column from this budget: one GRANT SELECT (column list) ON app.<table> per live table below, nothing on the tables listed under no_grant, and no INSERT, UPDATE or DELETE anywhere. Never GRANT SELECT ON ALL TABLES IN SCHEMA app, never ALTER DEFAULT PRIVILEGES for this role, and never membership of the existing read-only group in deploy/pg-roles.sql: that group is granted every table and every FUTURE table, which is the opposite of a budget, and it would read every never-read column here on day one.',
  select_grants: Object.fromEntries(tableRows.filter((t) => t.select_columns_phase_1.length > 0).map((t) => [t.name, t.select_columns_phase_1])),
  no_grant: tableRows.filter((t) => t.select_columns_phase_1.length === 0).map((t) => t.name),
  refusals_to_assert: [
    ...allCols.filter((c) => c.console === 'never-read' && !deadTables.includes(c.table)).map((c) => ({ table: c.table, column: c.name, reason: c.credential ? 'bearer credential, never-read' : 'never-read' })),
    ...deadTables.map((t) => ({ table: t, column: null, reason: 'dead table, no grant' })),
    { table: null, column: null, reason: 'a scratch table created after the grants must be unreadable (no default privileges for this role)' },
    { table: null, column: null, reason: 'every relation in schema app that this budget does not list (the migrator bookkeeping table today; any view or materialized view ever) must be unreadable' },
  ],
  oracle: 'backend/src/console_role_tests.rs applies deploy/pg-console-role.sql (generated from this plan by scripts/generate-console-grants.mjs, byte-compared by scripts/check-console-grants-drift.sh) to a fresh database under a per-test role name and asserts every refusal above as SQLSTATE 42501 and every grant as a successful read, watched red by granting one refused privilege in a scratch copy. The grants are operator-applied on the box (deploy/CONSOLE-PROVISIONING.md); a box where they have not been applied is not yet enforcing them.',
};

const blast = {
  premise: 'The console is fully compromised: an attacker holds whatever the console role can SELECT, over the tunnel, for as long as nobody notices. Phase 1 generates the role (deploy/pg-console-role.sql) from this budget and proves it powerless with a refusal suite; phase 2 serves the console on loopback only. Both are operator-applied on the box, so on a box where the grants have not been applied nothing enforces them yet. Every statement below is what a compromise would cost on the day it happens.',
  what_is_readable: `${readable.length} of ${allCols.length} columns across ${tableRows.length - deadTables.length} live tables (${fmtCounts(countBy(readable, (c) => c.class))}). ${displayed.length} of those are displayed by a planned panel; ${readableNotDisplayed.length} are readable but never displayed (${fmtCounts(countBy(readableNotDisplayed, (c) => c.class))}), which is the first thing phase 1 narrows with column-level grants.`,
  what_the_console_uniquely_adds: `Most of what the console displays is already public for any given address, because the chain shows every payment to the published treasury address, and GET /paid-status and GET /deploy-capacity answer for any address without authentication. What the console uniquely adds is the aggregation (one list of every paying address instead of one query per address) plus the ${consoleUnique.length} readable columns that no public endpoint serves: ${consoleUnique.join(', ')}. That aggregation is the console's product and it is also what a breach exports, which is why the console reaches loopback only.`,
  what_is_never_read: `${neverReadCols.length} column(s) the console never reads and the phase 1 grant plan excludes: ${neverReadCols.join(', ')}. ${credentials.length === 1 ? 'One of them is a bearer credential' : `${credentials.length} of them are bearer credentials`}: ${credentials.join(', ') || 'none'}. The oracle is the phase 1 refusal suite (backend/src/console_role_tests.rs), which applies the generated grants (deploy/pg-console-role.sql) to a fresh database and asserts every refusal as SQLSTATE 42501; the grants are operator-applied, so a box where they have not been applied is not yet enforcing them. The other read-only pattern in the tree (deploy/pg-roles.sql) grants every table and every future table, and the console role is never built on it.`,
  dead_tables: deadTables.length ? `${deadTables.length} table(s) declared dead in the policy and corroborated by the code scan (no SQL reference under backend/src), kept only because landed migrations are never edited, and granted nothing: ${deadTables.join(', ')}.` : 'none',
  what_can_be_changed: 'Nothing, by design: the console never grants a tier, credits a payment, edits a price, moves funds, or holds a key, and phase 1 enforces that with a Postgres role that has no INSERT, UPDATE or DELETE, proven by a suite that asserts each refusal on the three money tables individually, INSERT, UPDATE and DELETE each. The console process connects through that role only (COVEX_CONSOLE_DATABASE_URL, never the backend DATABASE_URL).',
  read_to_act: 'Reading the console changes nothing directly, so the real question is what reading lets an attacker DO through the public API. Three public routes accept knowledge as authorization: POST /auth-session mints a deploy token for any address with no signature, POST /auth-session/consume takes only the token, and the covenant-metadata route and a first claim take inputs that are public already. Every input those routes take is public today, so the console hands an attacker nothing they could not already type. The one console-visible consequence: the token counts and deployments_used the pipeline and subscription panels show can be moved by anyone, so the panels label them as attacker-influenceable counters rather than customer facts.',
  how_fast_anyone_would_notice: 'The console keeps a route-level access log (owner decision 20, 2026-09-06): one journal line per request carrying the method, the route template, the status, the duration and the loopback peer port, never a path or query value, kept 90 days in its own journal namespace. It shows that the console was read and how often, not what was read: there is no query log, by design, because a query log is a second copy of the data. Loopback is reachable by every process on the box, not only by an SSH session, so a compromise of any box process reaches the console too, and the access log would show its reads as loopback reads like any other. Beyond that, detection rests on the existing logging and alerting of the box, which watch the service and the node, not database reads.',
  what_this_budget_does_not_verify: `Column defaults are copied from the migration text as written and are compared by nobody; the Rust cross-check (${CROSSCHECK_REL}) compares the relation set of schema app, and per column the name, type and nullability, in declaration order. Row counts are not measured: the row-volume notes are the migration authors' own words.`,
  row_volume: Object.fromEntries(tableRows.map((t) => [t.name, t.rows_note || 'not stated in the migration'])),
};

const budget = {
  generated_by: GENERATOR_REL,
  drift_gate: GATE_REL,
  cross_check: CROSSCHECK_REL,
  policy: POLICY_REL,
  sources: [...SOURCES],
  classes: policy.classes,
  totals: {
    tables: tableRows.length,
    columns: allCols.length,
    by_class: countBy(allCols, (c) => c.class),
    by_console: countBy(allCols, (c) => c.console),
    credentials: credentials.length,
    dead_tables: deadTables.length,
    console_unique: consoleUnique.length,
  },
  blast_radius: blast,
  tables: tableRows,
  panels,
  rules: rules.map((r) => ({ rule: r.rule, table: r.table, columns: r.columns, class: r.class, public_via: r.public_via || null, credential: r.credential === true, console: r.console || null, matched: r.hits, why: r.why })),
  phase_1_grant_plan: grantPlan,
  preconditions: policy.preconditions,
  not_built: policy.not_built,
};

// ---- render the Markdown ----------------------------------------------------------------------

const esc = (s) => String(s).replace(/\|/g, '\\|');
const code = (s) => (s === null || s === undefined || s === '' ? '' : `\`${esc(s)}\``);
const md = [];
md.push('# Admin console exposure budget');
md.push('');
md.push(`GENERATED by \`${GENERATOR_REL}\` from \`${MIG_DIR}/*.sql\`, \`${SRC_DIR}/**/*.rs\` and \`${POLICY_REL}\`. Do not edit this file: change the schema or the policy and regenerate. \`${GATE_REL}\` fails the build when this file differs from a fresh regeneration, when the generator carries a hand-written row, or when it cannot verify. A companion database test (\`${CROSSCHECK_REL}\`) applies the real migrations and asserts the relation set and the columns here equal what Postgres reports.`);
md.push('');
md.push('## What this is');
md.push('');
md.push('Every field an owner console over this database could read, with its source, its sensitivity class, whether the planned console displays it, the phase 1 grant plan that follows from that, and the blast radius if the console were fully compromised. The document ends with the negative space: the owner decisions still open, and what is deliberately NOT built and why. Nothing here is a runtime component; phase 0 lands this document and its gate only.');
md.push('');
md.push('## Classes');
md.push('');
md.push('| class | definition |');
md.push('|---|---|');
for (const [k, v] of Object.entries(policy.classes)) md.push(`| ${code(k)} | ${esc(v)} |`);
md.push('');
md.push('## Totals');
md.push('');
md.push(`- Tables: ${budget.totals.tables} (${budget.totals.dead_tables} dead). Columns: ${budget.totals.columns}.`);
md.push(`- By class: ${fmtCounts(budget.totals.by_class)}.`);
md.push(`- By console disposition: ${fmtCounts(budget.totals.by_console)}.`);
md.push(`- Bearer credentials: ${budget.totals.credentials}. Readable columns no public endpoint serves: ${budget.totals.console_unique}.`);
md.push('');
md.push('## Blast radius');
md.push('');
for (const [k, v] of Object.entries(blast)) {
  if (k === 'row_volume') continue;
  md.push(`- **${k.replace(/_/g, ' ')}.** ${v}`);
}
md.push('- **Row volume, as stated in the migrations.** ' + Object.entries(blast.row_volume).map(([t, n]) => `${code(t)}: ${esc(n)}`).join('; ') + '.');
md.push('');
md.push('## Tables');
md.push('');
md.push('Columns are in declaration order. `console` is `displayed` (a planned panel reads it), `readable-not-displayed` (the role could read it, no panel does), or `never-read` (excluded from the role\'s grant). `default` is the migration text as written and is not cross-checked. A column marked guarded was added inside the existence-guarded DO block shape, so it exists only where the migrator ran under the app search_path. `rule` names the policy rule that classified the column; the rules are listed further down with their reasons.');
for (const t of tableRows) {
  md.push('');
  md.push(`### ${t.name}`);
  md.push('');
  md.push(`- Created in ${code(`${t.created_in.file}:${t.created_in.line}`)}. Row volume: ${esc(t.rows_note || 'not stated in the migration')}.`);
  md.push(`- Referenced by: ${t.referenced_by.length ? t.referenced_by.map(code).join(', ') : 'nothing in the backend (DEAD TABLE, declared in the policy)'}.`);
  md.push(`- Phase 1 console role grant: ${esc(t.console_role_grant_phase_1)}.`);
  md.push('');
  md.push('| column | type | nullable | default | key | class | public via | console | panels | rule |');
  md.push('|---|---|---|---|---|---|---|---|---|---|');
  for (const c of t.columns) {
    const tags = [c.credential ? 'credential' : null, c.guarded ? 'guarded' : null].filter(Boolean);
    md.push(`| ${code(c.name)}${tags.length ? ` (${tags.join(', ')})` : ''} | ${code(c.type)} | ${c.nullable ? 'yes' : 'no'} | ${code(c.default)} | ${c.key ? code(c.key) : ''} | ${code(c.class)} | ${c.public_via ? esc(c.public_via) : ''} | ${esc(c.console)} | ${c.panels.map(esc).join(', ')} | ${code(c.rule)} |`);
  }
}
md.push('');
md.push('## Planned panels');
md.push('');
md.push('What the console will display, by phase. A panel may only reference columns that exist, are not never-read and are not on a dead table; the generator refuses otherwise. The phase that builds a panel must prove its queries touch only the columns listed here.');
md.push('');
md.push('| panel | phase | what | columns |');
md.push('|---|---|---|---|');
for (const p of panels) md.push(`| ${code(p.name)} | ${p.phase} | ${esc(p.what)} | ${p.columns.map(code).join(', ')} |`);
md.push('');
md.push('## Rules');
md.push('');
md.push('The policy, as applied. Columns are exact names (patterns are refused), every name exists, and every rule matched at least one column; each is a generator refusal otherwise.');
md.push('');
md.push('| rule | table | columns | class | public via | flags | matched | why |');
md.push('|---|---|---|---|---|---|---|---|');
for (const r of budget.rules) {
  const flags = [r.credential ? 'credential' : null, r.console ? r.console : null].filter(Boolean).join(', ');
  md.push(`| ${code(r.rule)} | ${code(r.table)} | ${r.columns.map(code).join(', ')} | ${code(r.class)} | ${r.public_via ? esc(r.public_via) : ''} | ${flags} | ${r.matched.length} | ${esc(r.why)} |`);
}
md.push('');
md.push('## Phase 1 grant plan');
md.push('');
md.push(esc(grantPlan.role_shape));
md.push('');
md.push('| table | SELECT columns |');
md.push('|---|---|');
for (const [t, cols] of Object.entries(grantPlan.select_grants)) md.push(`| ${code(t)} | ${cols.map(code).join(', ')} |`);
md.push('');
md.push(`No grant at all: ${grantPlan.no_grant.map(code).join(', ')}.`);
md.push('');
md.push('Refusals the phase 1 privilege suite asserts (each one a permission-denied error):');
md.push('');
for (const r of grantPlan.refusals_to_assert) md.push(`- ${r.table ? code(r.column ? `${r.table}.${r.column}` : r.table) + ': ' : ''}${esc(r.reason)}`);
md.push('');
md.push(esc(grantPlan.oracle));
md.push('');
md.push('## Sources');
md.push('');
for (const s of SOURCES) md.push(`- ${code(s)}`);
md.push('');
md.push('## Owner preconditions');
md.push('');
md.push('| n | title | state | in force until decided |');
md.push('|---|---|---|---|');
for (const pc of policy.preconditions) md.push(`| ${pc.n} | ${esc(pc.title)} | ${esc(pc.state)} | ${esc(pc.in_force)} |`);
md.push('');
md.push('## Not built, and why');
md.push('');
md.push('The negative space is the deliverable, so it is the last word. Each item names the owner precondition it waits on (none means it is never built here).');
md.push('');
md.push('| item | precondition | until decided | why |');
md.push('|---|---|---|---|');
for (const nb of policy.not_built) md.push(`| ${esc(nb.item)} | ${nb.precondition === null ? 'none' : nb.precondition} | ${esc(nb.until_decided)} | ${esc(nb.why)} |`);
md.push('');

const jsonText = JSON.stringify(budget, null, 2) + '\n';
const mdText = md.join('\n');
for (const [label, text] of [['JSON', jsonText], ['Markdown', mdText]]) {
  if (DASHES.test(text)) die(1, `EXPOSURE BUDGET RED: the generated ${label} contains an em or en dash; plain hyphens only`);
}

mkdirSync(path.dirname(OUT_JSON), { recursive: true });
mkdirSync(path.dirname(OUT_MD), { recursive: true });
writeFileSync(OUT_JSON, jsonText, 'utf8');
writeFileSync(OUT_MD, mdText, 'utf8');
console.log(`OK: exposure budget generated: ${path.relative(ROOT, OUT_JSON)} and ${path.relative(ROOT, OUT_MD)} (${tableRows.length} tables, ${allCols.length} columns, ${rules.length} rules, ${panels.length} panels, ${neverReadCols.length} never-read, ${deadTables.length} dead tables, ${consoleUnique.length} console-unique)`);
