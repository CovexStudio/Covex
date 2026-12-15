#!/usr/bin/env bash
# Selftest for check-console-grants-drift.sh: watch every refusal path go red before trusting a
# green run (AGENTS.md rule 6 - a gate never seen red proves nothing).
#
# The phase 1 oracle names the planted reds that matter most: a reclassified column (the budget
# moves, the SQL does not) and a planted GRANT ON ALL TABLES. Both are here (red 1 and red 2).
# The rest prove the shapes that would widen the role without the budget noticing:
#
#   red 1  (exit 1): a granted column is RECLASSIFIED in a budget copy      -> DRIFT
#   red 2  (exit 1): GRANT SELECT ON ALL TABLES IN SCHEMA app is planted    -> widening shape
#   red 3  (exit 1): GRANT UPDATE on a live table is planted                 -> widening shape
#   red 4  (exit 1): ALTER DEFAULT PRIVILEGES is planted                     -> refused
#   red 5  (exit 1): a membership grant (GRANT <group> TO role) is planted   -> widening shape
#   red 6  (exit 1): NOLOGIN becomes LOGIN                                   -> refused
#   red 7  (exit 1): ALTER ROLE ... SUPERUSER is planted                     -> refused
#   red 8  (exit 1): a MUTATED GENERATOR grants a no_grant table; its own output
#                    matches it byte for byte (no drift), so only the budget
#                    cross-check can catch it                                -> no_grant contradiction
#   red 9  (exit 2): the committed SQL is missing                            -> CANNOT VERIFY
#   red 10 (exit 2): the SQL header names no role                            -> CANNOT VERIFY
#   red 11 (exit 1): the generator imports a sibling module                  -> refused
#   red 12 (exit 1): a quoted schema name is planted in the generator        -> hand-written row scan
#   red 13 (exit 1): a column is hand-removed from a GRANT line              -> DRIFT
#   red 14 (exit 1): a GRANT for a table the budget does not grant           -> DRIFT (regeneration differs)
#   red 15 (exit 1): the SQL header names ANOTHER role (a superuser)         -> refused
#   green:           the real tree passes.
set -u
HERE="$(cd "$(dirname "$0")/.." && pwd)"
GATE="$HERE/scripts/check-console-grants-drift.sh"
GEN="$HERE/scripts/generate-console-grants.mjs"
SQL="$HERE/deploy/pg-console-role.sql"
BUDGET="$HERE/docs/admin-console/exposure-budget.json"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
fail() { echo "SELFTEST FAIL: $1"; exit 1; }
[ -f "$SQL" ] || fail "no committed grants to mutate; generate and commit them first"
[ -f "$BUDGET" ] || fail "no committed budget to mutate"
[ -f "$GEN" ] || fail "no generator to mutate"

to_node() { if command -v cygpath >/dev/null 2>&1; then cygpath -m "$1"; else printf '%s' "$1"; fi; }
NTMP="$(to_node "$TMP")"; NBUDGET="$(to_node "$BUDGET")"; NGEN="$(to_node "$GEN")"; NHERE="$(to_node "$HERE")"

# Facts pulled from the committed files at runtime, so this file names no schema object verbatim.
ROLE="$(tr -d '\r' < "$SQL" | sed -n 's/^-- nologin: \([a-z_][a-z0-9_]*\)$/\1/p' | head -1)"
[ -n "$ROLE" ] || fail "the committed SQL names no role"
LIVE_TABLE=$(node -e 'const b=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")); console.log(Object.keys(b.phase_1_grant_plan.select_grants)[0])' "$NBUDGET")
LIVE_COLUMN=$(node -e 'const b=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")); const g=b.phase_1_grant_plan.select_grants; console.log(g[Object.keys(g)[0]][0])' "$NBUDGET")
[ -n "$LIVE_TABLE" ] && [ -n "$LIVE_COLUMN" ] || fail "could not read the committed budget"

expect_gate() { # <label> <expected-exit> <must-grep> gate-args...
  local label="$1" want="$2" needle="$3"; shift 3
  local out rc
  out=$(bash "$GATE" "$@" 2>&1); rc=$?
  [ "$rc" -eq "$want" ] || fail "$label: expected exit $want, got $rc ($out)"
  echo "$out" | grep -q -- "$needle" || fail "$label: output must contain '$needle' ($out)"
}
sql_copy() { tr -d '\r' < "$SQL" > "$1"; }

# -- red 1: a granted column reclassified in a budget copy ------------------------------------
node -e 'const fs=require("fs"); const b=JSON.parse(fs.readFileSync(process.argv[1],"utf8")); const g=b.phase_1_grant_plan.select_grants; const t=Object.keys(g)[0]; const c=g[t].pop(); b.phase_1_grant_plan.refusals_to_assert.push({table:t, column:c, reason:"planted reclassification"}); fs.writeFileSync(process.argv[2], JSON.stringify(b,null,2)+"\n");' "$NBUDGET" "$NTMP/reclassified.json" || fail "could not build the reclassified budget copy"
expect_gate "column reclassified" 1 "DRIFT" --budget "$TMP/reclassified.json"
echo "ok   [granted column reclassified in a budget copy]: red, exit 1, named as drift"

# -- red 2: GRANT ON ALL TABLES planted ----------------------------------------------------------
sql_copy "$TMP/all-tables.sql"; printf 'GRANT SELECT ON ALL TABLES IN SCHEMA app TO %s;\n' "$ROLE" >> "$TMP/all-tables.sql"
expect_gate "ON ALL TABLES planted" 1 "not one of the two allowed shapes" --sql "$TMP/all-tables.sql"
echo "ok   [GRANT ON ALL TABLES planted]: red, exit 1, refused as a widening shape"

# -- red 3: a write privilege planted -----------------------------------------------------------
sql_copy "$TMP/update.sql"; printf 'GRANT UPDATE ON app.%s TO %s;\n' "$LIVE_TABLE" "$ROLE" >> "$TMP/update.sql"
expect_gate "GRANT UPDATE planted" 1 "not one of the two allowed shapes" --sql "$TMP/update.sql"
echo "ok   [GRANT UPDATE on a live table planted]: red, exit 1, refused as a widening shape"

# -- red 4: default privileges planted ----------------------------------------------------------
sql_copy "$TMP/default.sql"; printf 'ALTER DEFAULT PRIVILEGES IN SCHEMA app GRANT SELECT ON TABLES TO %s;\n' "$ROLE" >> "$TMP/default.sql"
expect_gate "ALTER DEFAULT PRIVILEGES planted" 1 "ALTER DEFAULT PRIVILEGES" --sql "$TMP/default.sql"
echo "ok   [ALTER DEFAULT PRIVILEGES planted]: red, exit 1, refused"

# -- red 5: membership planted ------------------------------------------------------------------
sql_copy "$TMP/member.sql"; printf 'GRANT covex_app_readonly TO %s;\n' "$ROLE" >> "$TMP/member.sql"
expect_gate "membership planted" 1 "not one of the two allowed shapes" --sql "$TMP/member.sql"
echo "ok   [membership of the read-everything group planted]: red, exit 1, refused"

# -- red 6: LOGIN ---------------------------------------------------------------------------------
sql_copy "$TMP/login-src.sql"; sed 's/NOLOGIN/LOGIN/' "$TMP/login-src.sql" > "$TMP/login.sql"
cmp -s "$TMP/login-src.sql" "$TMP/login.sql" && fail "LOGIN mutation did not apply"
expect_gate "LOGIN planted" 1 "CREATE ROLE must be exactly" --sql "$TMP/login.sql"
echo "ok   [NOLOGIN turned into LOGIN]: red, exit 1, refused"

# -- red 7: ALTER ROLE SUPERUSER ------------------------------------------------------------------
sql_copy "$TMP/super.sql"; printf 'ALTER ROLE %s SUPERUSER;\n' "$ROLE" >> "$TMP/super.sql"
expect_gate "ALTER ROLE planted" 1 "ALTER ROLE" --sql "$TMP/super.sql"
echo "ok   [ALTER ROLE SUPERUSER planted]: red, exit 1, refused"

# -- red 8: a mutated generator grants a no_grant table; no drift against its own output ------------
# The no_grant table is PLANTED in a budget copy rather than borrowed from the committed one.
# Migration 0019 dropped the last two dead tables on 2026-09-07, so the committed budget's
# no_grant list is empty and this case used to abort the whole selftest. The property under test
# is not "a dead table exists", it is "a GRANT that contradicts no_grant is caught by the budget
# cross-check and by nothing else", and that property survives its subjects.
node -e '
const fs=require("fs"); const b=JSON.parse(fs.readFileSync(process.argv[1],"utf8"));
const plan=b.phase_1_grant_plan; const t=Object.keys(plan.select_grants)[0];
delete plan.select_grants[t];
plan.no_grant.push(t);
for (const row of b.tables) if (row.name===t) { row.dead=true; row.select_columns_phase_1=[]; }
fs.writeFileSync(process.argv[2], JSON.stringify(b,null,2)+"\n");
process.stdout.write(t);' "$NBUDGET" "$NTMP/budget-dead.json" > "$TMP/planted-table.txt" || fail "could not plant a no_grant table in a budget copy"
DEAD_TABLE="$(cat "$TMP/planted-table.txt")"
[ -n "$DEAD_TABLE" ] || fail "the planted budget copy names no no_grant table"

tr -d '\r' < "$GEN" > "$TMP/gen-dead.mjs"
node -e '
const fs=require("fs"); const f=process.argv[1]; let s=fs.readFileSync(f,"utf8");
const marker="mkdirSync(path.dirname(OUT)";
if(!s.includes(marker)) process.exit(3);
s=s.replace(marker, "const planted=noGrant[noGrant.length-1]; out.splice(out.length-4, 0, `GRANT SELECT (${known.get(planted).columns[0].name}) ON app.${planted} TO ${ROLE};`);\n"+marker);
fs.writeFileSync(f,s);' "$NTMP/gen-dead.mjs" || fail "could not mutate the generator copy for red 8"
node "$NTMP/gen-dead.mjs" --root "$NHERE" --budget "$NTMP/budget-dead.json" --role "$ROLE" --out "$NTMP/dead.sql" >/dev/null 2>&1 || fail "the mutated generator did not run"
grep -q "ON app.$DEAD_TABLE TO $ROLE;" "$TMP/dead.sql" || fail "the mutated generator did not grant the no_grant table"
expect_gate "mutated generator grants a no_grant table" 1 "no_grant" --sql "$TMP/dead.sql" --generator "$TMP/gen-dead.mjs" --budget "$TMP/budget-dead.json"
echo "ok   [mutated generator grants a no_grant table, no drift against itself]: red, exit 1, caught by the budget cross-check"

# -- red 9: committed SQL missing -----------------------------------------------------------------
expect_gate "missing SQL" 2 "CANNOT VERIFY" --sql "$TMP/not-there.sql"
echo "ok   [committed SQL missing]: red, exit 2, cannot verify"

# -- red 10: no role in the header ------------------------------------------------------------------
sql_copy "$TMP/norole-src.sql"; grep -v '^-- nologin: ' "$TMP/norole-src.sql" > "$TMP/norole.sql"
expect_gate "no role header" 2 "CANNOT VERIFY" --sql "$TMP/norole.sql"
echo "ok   [header names no role]: red, exit 2, cannot verify"

# -- red 15: the header names ANOTHER role (hostile critic 2026-09-07, A6) ---------------------------
# Every check in the gate is parameterised by the role in the header, so a file that renamed
# itself onto a superuser used to grade itself clean: it regenerated with that name and byte
# matched. The whole file is renamed, so nothing else is out of shape and only the header check
# can catch it.
sql_copy "$TMP/otherrole-src.sql"
sed "s/\b$ROLE\b/postgres/g" "$TMP/otherrole-src.sql" > "$TMP/otherrole.sql"
grep -q '^-- nologin: postgres$' "$TMP/otherrole.sql" || fail "could not plant another role in the header"
expect_gate "header names another role" 1 "may only ever grant" --sql "$TMP/otherrole.sql"
echo "ok   [header names another role]: red, exit 1, refused before anything is regenerated"

# -- red 11: sibling import -----------------------------------------------------------------------------
tr -d '\r' < "$GEN" > "$TMP/gen-import.mjs"; printf '\nimport { ROWS } from "./zz-rows.mjs";\n' >> "$TMP/gen-import.mjs"
expect_gate "sibling import planted" 1 "not a node builtin" --generator "$TMP/gen-import.mjs"
echo "ok   [sibling-module import planted in the generator]: red, exit 1, refused"

# -- red 12: quoted schema name in the generator ------------------------------------------------------
tr -d '\r' < "$GEN" > "$TMP/gen-quoted.mjs"; printf '\nconst HAND_WRITTEN_ROWS = ["%s", "%s"];\n' "$LIVE_TABLE" "$LIVE_COLUMN" >> "$TMP/gen-quoted.mjs"
expect_gate "quoted row planted" 1 "hand-written row" --generator "$TMP/gen-quoted.mjs"
echo "ok   [quoted schema name planted in the generator]: red, exit 1, caught by the canary scan"

# -- red 13: a column hand-removed from a GRANT line ------------------------------------------------
sql_copy "$TMP/narrow-src.sql"
node -e '
const fs=require("fs"); const [src,dst,table]=process.argv.slice(1); const lines=fs.readFileSync(src,"utf8").split("\n");
let done=false; const out=lines.map((l)=>{ if(!done && l.startsWith("GRANT SELECT (") && l.includes(" ON app."+table+" TO ")){ done=true; return l.replace(/^GRANT SELECT \(([^,)]*), /, "GRANT SELECT ("); } return l; });
if(!done) process.exit(3); fs.writeFileSync(dst, out.join("\n"));' "$NTMP/narrow-src.sql" "$NTMP/narrow.sql" "$LIVE_TABLE" || fail "could not narrow a GRANT line"
cmp -s "$TMP/narrow-src.sql" "$TMP/narrow.sql" && fail "narrowing mutation did not apply"
expect_gate "hand-narrowed GRANT" 1 "DRIFT" --sql "$TMP/narrow.sql"
echo "ok   [a column hand-removed from a GRANT line]: red, exit 1, named as drift"

# -- red 14: a GRANT for a table the budget does not grant ------------------------------------------------
sql_copy "$TMP/extra.sql"; printf 'GRANT SELECT (%s) ON app.%s TO %s;\n' "$LIVE_COLUMN" "$DEAD_TABLE" "$ROLE" >> "$TMP/extra.sql"
expect_gate "extra table granted by hand" 1 "DRIFT" --sql "$TMP/extra.sql"
echo "ok   [a hand-added GRANT on a table the budget does not grant]: red, exit 1, named as drift"

# -- green: the real tree ------------------------------------------------------------------------------
expect_gate "real tree" 0 "byte for byte"
echo "ok   [real tree]: green"

echo "SELFTEST PASS: fifteen refusal paths seen red (thirteen exit 1, two exit 2), green run byte-matches the committed grants."
