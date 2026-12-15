#!/usr/bin/env node
// generate-console-grants.mjs - phase 1 of the admin console track: the read-only role, GENERATED.
//
// Emits deploy/pg-console-role.sql from the phase_1_grant_plan block of the exposure budget
// (docs/admin-console/exposure-budget.json, itself generated from the migrations and the
// classification policy). The SQL creates one NOLOGIN role and grants it exactly what the budget
// allows: USAGE on schema app plus one column-list GRANT SELECT per live table. Nothing else.
//
// ZERO HAND-WRITTEN ROWS. This file contains no table name and no column name: every identifier
// in the output comes from the budget, and scripts/check-console-grants-drift.sh scans this file
// for every schema name the budget knows as a quoted literal or an object key, refusing any hit.
// It imports nothing but node builtins, so rows cannot hide in a sibling module either.
//
// What the output can never contain, by construction and by the gate:
//   - GRANT ... ON ALL TABLES (a future table would be readable on day one);
//   - ALTER DEFAULT PRIVILEGES (same failure, deferred);
//   - INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES or TRIGGER on anything;
//   - membership: the role is granted to nobody here and is a member of nothing;
//   - LOGIN, SUPERUSER, CREATEDB, CREATEROLE, REPLICATION or BYPASSRLS.
// The LOGIN role that connects as this role is provisioned by the operator on the box, over
// peer authentication with no password (deploy/CONSOLE-PROVISIONING.md), never by this file.
//
// Refusal discipline (AGENTS.md rule 7):
//   exit 2  the budget is missing or unreadable - CANNOT VERIFY, nothing emitted;
//   exit 1  the budget carries no grant plan, a name in it is not a plain identifier, a granted
//           table is also listed under no_grant, or the role name is not a plain identifier.
//
// Determinism: no timestamps, tables and columns in the budget's own order, LF line endings.
// Regenerating on an identical budget is byte-identical; that is what the drift gate compares.
//
// Usage: node scripts/generate-console-grants.mjs [--root <repo-root>] [--role <name>]
//            [--budget <file>] [--out <file>]
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
const KNOWN_FLAGS = ['--root', '--role', '--budget', '--out'];
for (let i = 0; i < args.length; i += 2) {
  if (!KNOWN_FLAGS.includes(args[i])) { console.error(`CANNOT VERIFY: unknown argument ${args[i]}`); process.exit(2); }
  if (!args[i + 1]) { console.error(`CANNOT VERIFY: ${args[i]} needs a value`); process.exit(2); }
}
const argOf = (flag, dflt) => {
  const i = args.indexOf(flag);
  return i >= 0 ? args[i + 1] : dflt;
};
const ROOT = path.resolve(argOf('--root', '.'));
const BUDGET_REL = 'docs/admin-console/exposure-budget.json';
const OUT_REL = 'deploy/pg-console-role.sql';
const GENERATOR_REL = 'scripts/generate-console-grants.mjs';
const GATE_REL = 'scripts/check-console-grants-drift.sh';
const SUITE_REL = 'backend/src/console_role_tests.rs';
const PROVISIONING_REL = 'deploy/CONSOLE-PROVISIONING.md';
const BUDGET = path.resolve(ROOT, argOf('--budget', BUDGET_REL));
const OUT = path.resolve(ROOT, argOf('--out', OUT_REL));
const ROLE = argOf('--role', 'covex_console');

const die = (code, msg) => { console.error(msg); process.exit(code); };
// A plain, unquoted Postgres identifier. Anything else is refused rather than quoted: a name
// that needs quoting is a name that can smuggle a second statement or a second object.
const IDENT = /^[a-z_][a-z0-9_]{0,62}$/;

if (!IDENT.test(ROLE)) die(1, `CONSOLE GRANTS RED: role name ${JSON.stringify(ROLE)} is not a plain identifier`);
if (!existsSync(BUDGET)) die(2, `CANNOT VERIFY: budget missing: ${BUDGET}`);
let budget;
try { budget = JSON.parse(readFileSync(BUDGET, 'utf8')); } catch (e) { die(2, `CANNOT VERIFY: budget unreadable: ${e.message}`); }
const plan = budget.phase_1_grant_plan;
if (!plan || typeof plan !== 'object') die(1, 'CONSOLE GRANTS RED: the budget carries no phase_1_grant_plan');
const grants = plan.select_grants;
if (!grants || typeof grants !== 'object' || Array.isArray(grants)) die(1, 'CONSOLE GRANTS RED: phase_1_grant_plan.select_grants is not an object');
const noGrant = plan.no_grant;
if (!Array.isArray(noGrant)) die(1, 'CONSOLE GRANTS RED: phase_1_grant_plan.no_grant is not an array');
const refusals = plan.refusals_to_assert;
if (!Array.isArray(refusals)) die(1, 'CONSOLE GRANTS RED: phase_1_grant_plan.refusals_to_assert is not an array');
if (!Array.isArray(budget.tables) || budget.tables.length === 0) die(1, 'CONSOLE GRANTS RED: the budget lists no tables');

const grantedTables = Object.keys(grants);
if (grantedTables.length === 0) die(1, 'CONSOLE GRANTS RED: the grant plan grants nothing, so there is nothing to generate');
const known = new Map(budget.tables.map((t) => [t.name, t]));
for (const t of grantedTables) {
  if (!IDENT.test(t)) die(1, `CONSOLE GRANTS RED: granted table ${JSON.stringify(t)} is not a plain identifier`);
  if (!known.has(t)) die(1, `CONSOLE GRANTS RED: granted table ${t} is not a table the budget lists`);
  if (noGrant.includes(t)) die(1, `CONSOLE GRANTS RED: table ${t} is both granted and listed under no_grant`);
  const cols = grants[t];
  if (!Array.isArray(cols) || cols.length === 0) die(1, `CONSOLE GRANTS RED: table ${t} has an empty column list`);
  const live = new Set(known.get(t).columns.map((c) => c.name));
  for (const c of cols) {
    if (!IDENT.test(c)) die(1, `CONSOLE GRANTS RED: column ${JSON.stringify(c)} of ${t} is not a plain identifier`);
    if (!live.has(c)) die(1, `CONSOLE GRANTS RED: column ${t}.${c} is granted but the budget does not list it`);
  }
  if (new Set(cols).size !== cols.length) die(1, `CONSOLE GRANTS RED: table ${t} grants a column twice`);
}
for (const t of noGrant) {
  if (!IDENT.test(t)) die(1, `CONSOLE GRANTS RED: no_grant table ${JSON.stringify(t)} is not a plain identifier`);
  if (!known.has(t)) die(1, `CONSOLE GRANTS RED: no_grant table ${t} is not a table the budget lists`);
}
// Every refusal that names a column must name a column that is NOT granted: a refusal the
// grants contradict would make the suite assert two opposite things about one column.
for (const r of refusals) {
  if (r.table === null) continue;
  if (!IDENT.test(r.table)) die(1, `CONSOLE GRANTS RED: refusal names a table that is not a plain identifier: ${JSON.stringify(r.table)}`);
  if (r.column === null) {
    if (grantedTables.includes(r.table)) die(1, `CONSOLE GRANTS RED: ${r.table} is refused whole and also granted`);
    continue;
  }
  if (!IDENT.test(r.column)) die(1, `CONSOLE GRANTS RED: refusal names a column that is not a plain identifier: ${JSON.stringify(r.column)}`);
  if ((grants[r.table] || []).includes(r.column)) die(1, `CONSOLE GRANTS RED: ${r.table}.${r.column} is both refused and granted`);
}

const totalColumns = budget.tables.reduce((n, t) => n + t.columns.length, 0);
const grantedColumns = grantedTables.reduce((n, t) => n + grants[t].length, 0);
const refusedColumns = refusals.filter((r) => r.column !== null).map((r) => `${r.table}.${r.column}`);
const quote = (s) => "'" + s + "'";

const out = [];
out.push(`-- ${OUT_REL} - the admin console's read-only Postgres role.`);
out.push(`-- GENERATED by ${GENERATOR_REL} from ${BUDGET_REL} (phase_1_grant_plan).`);
out.push(`-- Never edit by hand: ${GATE_REL} regenerates this file and byte-compares it, and refuses`);
out.push('-- any write privilege, any ON ALL TABLES, any default privilege, any membership and any');
out.push('-- LOGIN it finds here.');
out.push('--');
out.push('-- OPERATOR-APPLIED, AS SUPERUSER, AFTER THE APP HAS BOOTED ONCE (so schema app and every');
out.push('-- table exist). Deliberately NOT a sqlx migration, same rule as deploy/pg-roles.sql: the');
out.push('-- migrator runs as the app role, and CREATE ROLE needs superuser.');
out.push('--');
out.push(`--     sudo -u postgres psql -d covex_app -v ON_ERROR_STOP=1 -f ${OUT_REL}`);
out.push('--');
out.push('-- Idempotent: re-running converges the grants to the budget, because the REVOKE lines');
out.push('-- drop whatever an earlier version of this file granted before the GRANT lines run.');
out.push('--');
out.push(`-- nologin: ${ROLE}`);
out.push('-- shape: NOLOGIN; USAGE on schema app; one column-list GRANT SELECT per live table;');
out.push('--   nothing on the dead tables; no INSERT, UPDATE or DELETE anywhere; never ON ALL TABLES;');
out.push('--   no default privileges; member of no role and granted to nobody here. The LOGIN role');
out.push(`--   that connects as this role is provisioned on the box by the operator (${PROVISIONING_REL}),`);
out.push('--   over peer authentication, with no password.');
out.push(`-- oracle: ${SUITE_REL} applies this file to a fresh database under a per-test role`);
out.push('--   name and asserts every refusal below as SQLSTATE 42501 and every grant as a read.');
out.push(`-- granted: ${grantedColumns} of ${totalColumns} columns across ${grantedTables.length} of ${budget.tables.length} tables`);
out.push(`-- granted nothing (dead tables): ${noGrant.length ? noGrant.join(', ') : 'none'}`);
out.push(`-- refused columns on live tables: ${refusedColumns.length ? refusedColumns.join(', ') : 'none'}`);
out.push('');
out.push('DO $$');
out.push('BEGIN');
out.push(`    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = ${quote(ROLE)}) THEN`);
out.push(`        CREATE ROLE ${ROLE} NOLOGIN;`);
out.push('    END IF;');
out.push('END');
out.push('$$;');
out.push('');
out.push('-- Converge first: every privilege an earlier version of this file may have granted goes,');
out.push('-- then exactly the budget is granted. A REVOKE on ALL TABLES is the opposite of the grant');
out.push('-- shape this file must never contain; the gate allows the REVOKE and refuses the GRANT.');
out.push(`REVOKE ALL PRIVILEGES ON ALL TABLES IN SCHEMA app FROM ${ROLE};`);
out.push(`REVOKE ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA app FROM ${ROLE};`);
out.push(`REVOKE ALL PRIVILEGES ON SCHEMA app FROM ${ROLE};`);
out.push(`GRANT USAGE ON SCHEMA app TO ${ROLE};`);
out.push('');
for (const t of grantedTables) {
  const cols = grants[t];
  const live = known.get(t).columns.length;
  const refusedHere = refusals.filter((r) => r.table === t && r.column !== null).map((r) => r.column);
  out.push(`-- ${t}: ${cols.length} of ${live} columns${refusedHere.length ? `; refused: ${refusedHere.join(', ')}` : ''}`);
  out.push(`GRANT SELECT (${cols.join(', ')}) ON app.${t} TO ${ROLE};`);
}
out.push('');
for (const t of noGrant) out.push(`-- ${t}: dead table, granted nothing`);
out.push('-- Not granted, and asserted unreadable by the suite: every relation in schema app that the');
out.push('-- budget does not list (the migrator bookkeeping table today, any view ever), and any table');
out.push('-- created after this file ran (no default privileges exist for this role).');
out.push('');

mkdirSync(path.dirname(OUT), { recursive: true });
writeFileSync(OUT, out.join('\n'));
console.log(`OK: console grants generated: ${path.relative(ROOT, OUT)} (role ${ROLE}, ${grantedTables.length} tables granted, ${grantedColumns} of ${totalColumns} columns, ${noGrant.length} tables granted nothing, ${refusals.length} refusals for the suite)`);
