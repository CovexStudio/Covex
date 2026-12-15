#!/usr/bin/env bash
# Selftest for check-exposure-budget-drift.sh: watch every refusal path go red before trusting a
# green run (AGENTS.md rule 6 - a gate never seen red proves nothing).
#
# The phase oracle for the exposure budget names two planted mutations by name: reclassify one
# field's sensitivity, and add a fake field. Both are here (red 1 and red 2). The rest prove the
# generator's own refusals, which are what make the budget an allowlist instead of a snapshot,
# and were each added because a hostile review PRODUCED the green-while-wrong run they now catch:
#
#   red 1  (exit 1): one committed field is RECLASSIFIED in a JSON copy    -> DRIFT, named as drift
#   red 2  (exit 1): a FAKE FIELD is added to a JSON copy                  -> DRIFT
#   red 3  (exit 1): a class cell is edited in the MARKDOWN copy only      -> DRIFT (the md side of the loop is live)
#   red 4  (exit 1): a quoted row literal is planted in the generator      -> hand-written row scan
#   red 5  (exit 1): an UNQUOTED object-key row is planted in the generator-> hand-written row scan
#   red 6  (exit 1): the generator imports a sibling module                -> refused, rows could hide there
#   red 7  (exit 2): the committed budget is missing                       -> CANNOT VERIFY
#   red 8  (exit 2): the generator cannot see its sources (empty root)     -> CANNOT VERIFY, nothing emitted
#   red 9  (exit 1): a migration adds a column the policy does not name    -> UNCLASSIFIED, red through the gate
#   red 10 (exit 1): a rule names a column that does not exist             -> refused
#   red 11 (exit 1): a rule entry is a catch-all pattern                   -> refused, not an identifier
#   red 12 (exit 1): a rule entry is a WIDENED pattern that dodges probes  -> refused, not an identifier
#   red 13 (exit 1): the policy carries a schema-owned attribute           -> refused, the policy classifies only
#   red 14 (exit 1): a panel references a never-read column                -> refused
#   red 15 (exit 1): a migration drops a column                            -> refused, never a smaller budget
#   red 16 (exit 1): a MULTI-ACTION ALTER TABLE adds two columns at once   -> refused (the second column would vanish)
#   red 17 (exit 1): a MATERIALIZED VIEW copies a credential column        -> refused (invisible to information_schema)
#   red 18 (exit 1): an UNLOGGED TABLE is created                          -> refused
#   red 19 (exit 0): a CREATE TABLE inside a block comment                 -> ignored, budget byte-identical (no ghost table)
#   red 20 (exit 1): DDL inside a DO block that is not the guard shape     -> refused, control flow is not guessed
#   red 21 (exit 0): a prose comment naming a dead table after FROM        -> ignored, the table stays dead
#   red 22 (exit 1): a new table nothing references, not declared dead     -> refused
#   red 23 (exit 1): a live table declared dead                            -> refused
#   red 24 (exit 1): an em dash in the policy                              -> refused
#   red 25 (exit 1): DROP TABLE in a spelling the parser does not model    -> refused, no guessing which objects left
#   red 26 (exit 1): DROP TABLE IF EXISTS on a table never created         -> refused, IF EXISTS makes it silent in Postgres
#   red 27 (exit 0): a modelled DROP TABLE                                 -> the table and all its columns leave the budget
#   green:           the real tree passes.
set -u
HERE="$(cd "$(dirname "$0")/.." && pwd)"
GATE="$HERE/scripts/check-exposure-budget-drift.sh"
GEN="$HERE/scripts/generate-exposure-budget.mjs"
JSON="$HERE/docs/admin-console/exposure-budget.json"
MD="$HERE/docs/admin-console/exposure-budget.md"
POLICY="$HERE/docs/admin-console/exposure-policy.json"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
fail() { echo "SELFTEST FAIL: $1"; exit 1; }
[ -f "$JSON" ] || fail "no committed budget to mutate; generate and commit it first"
[ -f "$MD" ] || fail "no committed markdown budget to mutate"
[ -f "$POLICY" ] || fail "no policy to mutate"

# Paths handed to node must be visible to node (POSIX mktemp paths are not, on Windows).
NTMP="$TMP"; NJSON="$JSON"; NPOLICY="$POLICY"; NHERE="$HERE"
if command -v cygpath >/dev/null 2>&1; then
  NTMP="$(cygpath -m "$TMP")"; NJSON="$(cygpath -m "$JSON")"; NPOLICY="$(cygpath -m "$POLICY")"; NHERE="$(cygpath -m "$HERE")"
fi

# Facts pulled from the committed budget and policy at runtime, so this file names no schema
# object and no class verbatim (the same discipline the gate holds the generator to).
LIVE_TABLE=$(node -e 'const b=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")); const t=b.tables.find(t=>!t.dead); console.log(t.name)' "$NJSON")
LIVE_COLUMN=$(node -e 'const b=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")); const t=b.tables.find(t=>!t.dead); console.log(t.columns[0].name)' "$NJSON")
# There is no dead table in the committed budget any more (the last two were dropped by
# migration 0019 on 2026-09-07), so red 21 plants its own rather than borrowing one. `dead` is
# still passed to mutate_policy for shape, as the empty string, and no red uses it.
DEAD_TABLE=""
FIRST_CLASS=$(node -e 'const b=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")); console.log(Object.keys(b.classes)[0])' "$NJSON")
NEVER_READ=$(node -e 'const b=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")); for (const t of b.tables) { if (t.dead) continue; for (const c of t.columns) if (c.console === "never-read") { console.log(t.name + "." + c.name); process.exit(0); } } process.exit(3)' "$NJSON") || fail "the committed budget marks no live column never-read, so red 14 cannot be planted"
CRED_TABLE=$(node -e 'const b=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")); for (const t of b.tables) for (const c of t.columns) if (c.credential) { console.log(t.name + " " + c.name); process.exit(0); } process.exit(3)' "$NJSON") || fail "the committed budget marks no credential, so red 17 cannot be planted"
CRED_COL="${CRED_TABLE#* }"; CRED_TABLE="${CRED_TABLE%% *}"
[ -n "$LIVE_TABLE" ] && [ -n "$LIVE_COLUMN" ] && [ -n "$FIRST_CLASS" ] || fail "could not read the committed budget"

expect_gate() { # <label> <expected-exit> <must-grep> gate-args...
  local label="$1" want="$2" needle="$3"; shift 3
  local out rc
  out=$(bash "$GATE" "$@" 2>&1); rc=$?
  [ "$rc" -eq "$want" ] || fail "$label: expected exit $want, got $rc ($out)"
  echo "$out" | grep -q -- "$needle" || fail "$label: output must contain '$needle' ($out)"
}
expect_gen() { # <label> <expected-exit> <must-grep> <policy> <root>
  local label="$1" want="$2" needle="$3" pol="$4" root="$5" rc
  node "$GEN" --root "$root" --policy "$pol" --out-json "$NTMP/o-$RANDOM.json" --out-md "$NTMP/o-$RANDOM.md" > "$TMP/gen.log" 2>&1; rc=$?
  [ "$rc" -eq "$want" ] || fail "$label: expected generator exit $want, got $rc ($(cat "$TMP/gen.log"))"
  grep -q -- "$needle" "$TMP/gen.log" || fail "$label: generator output must contain '$needle' ($(cat "$TMP/gen.log"))"
}
# A scratch root with the REAL migrations, sources and policy, for schema-side mutations.
scratch() {
  local dir="$1"
  rm -rf "$dir"
  mkdir -p "$dir/backend" "$dir/docs/admin-console"
  cp -r "$HERE/backend/migrations" "$dir/backend/migrations"
  cp -r "$HERE/backend/src" "$dir/backend/src"
  cp "$POLICY" "$dir/docs/admin-console/exposure-policy.json"
}
mutate_policy() { # <out> <js body operating on p>
  node -e 'const fs=require("fs"); const p=JSON.parse(fs.readFileSync(process.argv[1],"utf8")); const f=new Function("p","cls","never","dead","live",process.argv[3]); f(p,process.argv[4],process.argv[5],process.argv[6],process.argv[7]); fs.writeFileSync(process.argv[2], JSON.stringify(p,null,2)+"\n");' "$NPOLICY" "$1" "$2" "$FIRST_CLASS" "$NEVER_READ" "$DEAD_TABLE" "$LIVE_TABLE" || fail "could not build a policy copy for: $2"
}

# -- red 1: reclassify one committed field (JSON) -----------------------------------------------
node -e 'const fs=require("fs"); const b=JSON.parse(fs.readFileSync(process.argv[1],"utf8")); b.tables[0].columns[0].class="planted-class"; fs.writeFileSync(process.argv[2], JSON.stringify(b,null,2)+"\n");' "$NJSON" "$NTMP/reclassified.json" || fail "could not build the reclassified copy"
expect_gate "field reclassified (json)" 1 "DRIFT" --budget-json "$TMP/reclassified.json"
echo "ok   [field reclassified in a JSON copy]: red, exit 1, named as drift"

# -- red 2: add a fake field (JSON) ------------------------------------------------------------------
node -e 'const fs=require("fs"); const b=JSON.parse(fs.readFileSync(process.argv[1],"utf8")); b.tables[0].columns.push({...b.tables[0].columns[0], name:"planted_fake_field"}); b.totals.columns+=1; fs.writeFileSync(process.argv[2], JSON.stringify(b,null,2)+"\n");' "$NJSON" "$NTMP/fake-field.json" || fail "could not build the fake-field copy"
expect_gate "fake field (json)" 1 "DRIFT" --budget-json "$TMP/fake-field.json"
echo "ok   [fake field planted in a JSON copy]: red, exit 1, named as drift"

# -- red 3: reclassify in the MARKDOWN copy only -------------------------------------------------------
sed '0,/never-read/s//planted-class/' "$MD" > "$TMP/reclassified.md"
cmp -s "$MD" "$TMP/reclassified.md" && fail "md mutation did not apply"
expect_gate "field reclassified (md only)" 1 "DRIFT" --budget-md "$TMP/reclassified.md"
echo "ok   [class edited in the markdown copy only]: red, exit 1, the markdown side is compared too"

# -- red 4: quoted hand-written row in the generator ---------------------------------------------------
cp "$GEN" "$TMP/gen-quoted.mjs"
printf '\nconst HAND_WRITTEN_ROWS = ["%s", "%s"];\n' "$LIVE_TABLE" "$LIVE_COLUMN" >> "$TMP/gen-quoted.mjs"
expect_gate "quoted row planted" 1 "hand-written row" --generator "$TMP/gen-quoted.mjs"
echo "ok   [quoted row planted in the generator]: red, exit 1, caught by the canary scan"

# -- red 5: unquoted object-key row in the generator ---------------------------------------------------
cp "$GEN" "$TMP/gen-keyed.mjs"
printf '\nconst HAND_ROWS = { %s: { %s: 1 } };\n' "$LIVE_TABLE" "$LIVE_COLUMN" >> "$TMP/gen-keyed.mjs"
expect_gate "object-key row planted" 1 "hand-written row" --generator "$TMP/gen-keyed.mjs"
echo "ok   [unquoted object-key row planted in the generator]: red, exit 1, caught by the canary scan"

# -- red 6: the generator imports a sibling module ------------------------------------------------------
cp "$GEN" "$TMP/gen-import.mjs"
printf '\nimport { ROWS } from "./zz-rows.mjs";\n' >> "$TMP/gen-import.mjs"
expect_gate "sibling import planted" 1 "not a node builtin" --generator "$TMP/gen-import.mjs"
echo "ok   [sibling-module import planted in the generator]: red, exit 1, refused"

# -- red 7: the committed budget is missing --------------------------------------------------------------
expect_gate "missing budget" 2 "CANNOT VERIFY" --budget-json "$TMP/not-there.json"
echo "ok   [budget missing]: red, exit 2, cannot verify"

# -- red 8: the generator cannot see its sources --------------------------------------------------------
mkdir -p "$TMP/empty-root"
node "$GEN" --root "$NTMP/empty-root" --out-json "$NTMP/never-written.json" --out-md "$NTMP/never-written.md" >/dev/null 2>&1
rc=$?
[ "$rc" -eq 2 ] || fail "empty root: expected generator exit 2, got $rc"
[ ! -f "$TMP/never-written.json" ] || fail "empty root: the generator must not emit a budget built from nothing"
echo "ok   [sources missing]: generator red, exit 2, nothing emitted"

# -- red 9: a migration adds a column the policy does not name -------------------------------------------
scratch "$TMP/root9"
printf 'ALTER TABLE app.%s ADD COLUMN IF NOT EXISTS planted_probe text;\n' "$LIVE_TABLE" > "$TMP/root9/backend/migrations/9999_planted.sql"
expect_gate "unclassified column" 1 "planted_probe" --root "$TMP/root9" --policy "$TMP/root9/docs/admin-console/exposure-policy.json"
echo "ok   [new column the policy does not name]: red through the gate, exit 1, names the column"

# -- red 10: a rule names a column that does not exist ---------------------------------------------------
mutate_policy "$NTMP/policy-missing-col.json" 'p.rules.push({ rule: "planted-rule", table: "*", columns: ["planted_nothing_matches"], class: cls, why: "planted by the selftest" });'
expect_gen "rule naming a missing column" 1 "does not exist" "$NTMP/policy-missing-col.json" "$NHERE"
echo "ok   [rule names a column that does not exist]: generator red, exit 1, refused"

# -- red 11: a rule entry is a catch-all pattern ---------------------------------------------------------
mutate_policy "$NTMP/policy-catch-all.json" 'p.rules[0].columns = ["^.*$"];'
expect_gen "catch-all rule" 1 "not a column identifier" "$NTMP/policy-catch-all.json" "$NHERE"
echo "ok   [catch-all rule entry]: generator red, exit 1, refused as not an identifier"

# -- red 12: a widened pattern that dodges a probe string -----------------------------------------------
mutate_policy "$NTMP/policy-widened.json" 'p.rules[0].columns.push("[a-y_]{1,28}");'
expect_gen "widened rule" 1 "not a column identifier" "$NTMP/policy-widened.json" "$NHERE"
echo "ok   [widened rule entry]: generator red, exit 1, refused as not an identifier"

# -- red 13: the policy carries a schema-owned attribute -------------------------------------------------
mutate_policy "$NTMP/policy-schema-owned.json" 'p.rules[0].type = "text";'
expect_gen "schema-owned key" 1 "schema-owned" "$NTMP/policy-schema-owned.json" "$NHERE"
echo "ok   [schema-owned attribute in the policy]: generator red, exit 1, refused"

# -- red 14: a panel references a never-read column ------------------------------------------------------
mutate_policy "$NTMP/policy-panel-never-read.json" 'p.panels[Object.keys(p.panels)[0]].columns.push(never);'
expect_gen "never-read panel reference" 1 "never-read" "$NTMP/policy-panel-never-read.json" "$NHERE"
echo "ok   [panel reads a never-read column]: generator red, exit 1, refused"

# -- red 15: a migration drops a column -------------------------------------------------------------------
scratch "$TMP/root15"
printf 'ALTER TABLE app.%s DROP COLUMN %s;\n' "$LIVE_TABLE" "$LIVE_COLUMN" > "$TMP/root15/backend/migrations/9999_planted.sql"
expect_gate "drop column" 1 "does not model" --root "$TMP/root15" --policy "$TMP/root15/docs/admin-console/exposure-policy.json"
echo "ok   [DROP COLUMN]: red through the gate, exit 1, refused"

# -- red 16: a multi-action ALTER TABLE ------------------------------------------------------------------
scratch "$TMP/root16"
printf 'ALTER TABLE app.%s ADD COLUMN IF NOT EXISTS planted_a text, ADD COLUMN IF NOT EXISTS planted_b text;\n' "$LIVE_TABLE" > "$TMP/root16/backend/migrations/9999_planted.sql"
expect_gate "multi-action alter" 1 "multi-action" --root "$TMP/root16" --policy "$TMP/root16/docs/admin-console/exposure-policy.json"
echo "ok   [multi-action ALTER TABLE]: red through the gate, exit 1, refused (the second column cannot vanish)"

# -- red 17: a materialized view copying a credential column -------------------------------------------
scratch "$TMP/root17"
printf 'CREATE MATERIALIZED VIEW IF NOT EXISTS app.planted_copy AS SELECT %s FROM app.%s;\n' "$CRED_COL" "$CRED_TABLE" > "$TMP/root17/backend/migrations/9999_planted.sql"
expect_gate "materialized view" 1 "does not model" --root "$TMP/root17" --policy "$TMP/root17/docs/admin-console/exposure-policy.json"
echo "ok   [MATERIALIZED VIEW over a credential]: red through the gate, exit 1, refused"

# -- red 18: an unlogged table ----------------------------------------------------------------------------
scratch "$TMP/root18"
printf 'CREATE UNLOGGED TABLE app.planted_shadow (%s text NOT NULL);\n' "$CRED_COL" > "$TMP/root18/backend/migrations/9999_planted.sql"
expect_gate "unlogged table" 1 "does not model" --root "$TMP/root18" --policy "$TMP/root18/docs/admin-console/exposure-policy.json"
echo "ok   [UNLOGGED TABLE]: red through the gate, exit 1, refused"

# -- red 19: a CREATE TABLE inside a block comment is ignored -------------------------------------------
scratch "$TMP/root19"
printf '/* superseded: CREATE TABLE IF NOT EXISTS app.planted_ghost (id bigint NOT NULL, network text NOT NULL); */\n' > "$TMP/root19/backend/migrations/9999_planted.sql"
# The extra migration FILE joins the budget's source list, so byte-identity is not the test;
# the test is that nothing inside the comment became a table.
node "$GEN" --root "$NTMP/root19" --policy "$NTMP/root19/docs/admin-console/exposure-policy.json" --out-json "$NTMP/o19.json" --out-md "$NTMP/o19.md" > "$TMP/gen.log" 2>&1
rc=$?
[ "$rc" -eq 0 ] || fail "block-commented create: expected generator exit 0, got $rc ($(cat "$TMP/gen.log"))"
grep -q "planted_ghost" "$TMP/o19.json" && fail "block-commented create: the ghost table entered the budget"
echo "ok   [CREATE TABLE inside a block comment]: ignored, generator exit 0, no ghost table in the budget"

# -- red 20: DDL inside a DO block that is not the guard shape ----------------------------------------
scratch "$TMP/root20"
printf 'DO $$ BEGIN IF false THEN ALTER TABLE %s ADD COLUMN IF NOT EXISTS planted_never smallint NOT NULL DEFAULT 1; END IF; END $$;\n' "$LIVE_TABLE" > "$TMP/root20/backend/migrations/9999_planted.sql"
expect_gate "unguarded DO block" 1 "DO block" --root "$TMP/root20" --policy "$TMP/root20/docs/admin-console/exposure-policy.json"
echo "ok   [DDL in a DO block outside the guard shape]: red through the gate, exit 1, refused"

# -- red 21: a prose comment naming a dead table after FROM does not make it live --------------------
# The dead table is PLANTED here (created by a migration, declared dead in that root's policy)
# because the committed budget no longer carries one. The mutation under test is the COMMENT: a
# table nothing reads must stay dead even when prose in the sources names it after FROM / INTO.
scratch "$TMP/root21"
printf 'CREATE TABLE IF NOT EXISTS app.planted_dead (planted_id bigint PRIMARY KEY, planted_note text NOT NULL);\n' > "$TMP/root21/backend/migrations/9999_planted.sql"
node -e 'const fs=require("fs"); const f=process.argv[1]; const p=JSON.parse(fs.readFileSync(f,"utf8")); p.rules.unshift({rule:"planted-dead",table:"planted_dead",columns:["planted_id","planted_note"],class:Object.keys(p.classes)[0],console:"never-read",why:"Planted by the selftest."}); p.dead_tables.push("planted_dead"); fs.writeFileSync(f, JSON.stringify(p,null,2)+"\n");' "$NTMP/root21/docs/admin-console/exposure-policy.json" || fail "could not plant the dead table in the root21 policy"
printf '\n// nothing reads FROM planted_dead any more; the rows were never migrated INTO planted_dead either.\n' >> "$TMP/root21/backend/src/db.rs"
node "$GEN" --root "$NTMP/root21" --policy "$NTMP/root21/docs/admin-console/exposure-policy.json" --out-json "$NTMP/o21.json" --out-md "$NTMP/o21.md" > "$TMP/gen.log" 2>&1
rc=$?
[ "$rc" -eq 0 ] || fail "prose comment on a dead table: expected generator exit 0, got $rc ($(cat "$TMP/gen.log"))"
node -e 'const b=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")); const t=b.tables.find(t=>t.name==="planted_dead"); if(!t) {console.error("planted_dead missing from the budget"); process.exit(1)} if(!t.dead) {console.error("the prose comment made planted_dead live"); process.exit(1)} if(t.select_columns_phase_1.length!==0) {console.error("a dead table was granted columns"); process.exit(1)}' "$NTMP/o21.json" || fail "prose comment on a dead table: the comment made it live"
echo "ok   [prose comment naming a dead table]: ignored, the table stays dead and is granted nothing"

# -- red 22: a new table nothing references, not declared dead -------------------------------------------
scratch "$TMP/root22"
printf 'CREATE TABLE IF NOT EXISTS app.planted_orphan (id bigint PRIMARY KEY, network text NOT NULL);\n' > "$TMP/root22/backend/migrations/9999_planted.sql"
expect_gate "orphan table" 1 "dead_tables" --root "$TMP/root22" --policy "$TMP/root22/docs/admin-console/exposure-policy.json"
echo "ok   [unreferenced table not declared dead]: red through the gate, exit 1, refused"

# -- red 23: a live table declared dead --------------------------------------------------------------------
mutate_policy "$NTMP/policy-live-dead.json" 'p.dead_tables.push(live);'
expect_gen "live table declared dead" 1 "declared dead but" "$NTMP/policy-live-dead.json" "$NHERE"
echo "ok   [live table declared dead]: generator red, exit 1, refused"

# -- red 24: an em dash in the policy ------------------------------------------------------------------------
# Built at runtime from a code point so this selftest never carries the character itself.
mutate_policy "$NTMP/policy-dash.json" 'p.rules[0].why = "planted " + String.fromCharCode(0x2014) + " dash";'
expect_gen "em dash" 1 "em or en dash" "$NTMP/policy-dash.json" "$NHERE"
echo "ok   [em dash in the policy]: generator red, exit 1, refused"

# -- red 25: a DROP TABLE spelling the parser does not model ------------------------------------------
# Exactly one spelling is modelled (DROP TABLE IF EXISTS app.<name>;). A bare DROP TABLE, a
# CASCADE, an unqualified name or several tables in one statement must stay refused: the parser
# would be guessing which objects actually left, and a table it guessed wrong about is a table the
# console could still be granted.
scratch "$TMP/root25"
printf 'DROP TABLE app.%s;\n' "$LIVE_TABLE" > "$TMP/root25/backend/migrations/9999_planted.sql"
expect_gate "unmodelled drop table" 1 "modelled shape" --root "$TMP/root25" --policy "$TMP/root25/docs/admin-console/exposure-policy.json"
echo "ok   [DROP TABLE without IF EXISTS]: red through the gate, exit 1, refused"

# -- red 26: dropping a table no migration created -----------------------------------------------------
# IF EXISTS makes this silent in Postgres, which is exactly how a misspelled table name leaves the
# real table live while the migration reads as if it retired it.
scratch "$TMP/root26"
printf 'DROP TABLE IF EXISTS app.planted_absent;\n' > "$TMP/root26/backend/migrations/9999_planted.sql"
expect_gate "drop of an uncreated table" 1 "no earlier migration created" --root "$TMP/root26" --policy "$TMP/root26/docs/admin-console/exposure-policy.json"
echo "ok   [DROP TABLE IF EXISTS on a table nothing created]: red through the gate, exit 1, refused"

# -- red 27: a modelled DROP TABLE takes the table and every column with it ----------------------------
# The positive half of the same modelling: a retired table must leave the budget entirely, so the
# console role can hold no grant on an object Postgres no longer has. Created in 9998, dropped in
# 9999, and neither the table nor its columns may survive into the budget.
scratch "$TMP/root27"
printf 'CREATE TABLE IF NOT EXISTS app.planted_retired (id bigint PRIMARY KEY, planted_secret text NOT NULL);\n' > "$TMP/root27/backend/migrations/9998_planted.sql"
printf 'DROP TABLE IF EXISTS app.planted_retired;\n' > "$TMP/root27/backend/migrations/9999_planted.sql"
node "$GEN" --root "$NTMP/root27" --policy "$NTMP/root27/docs/admin-console/exposure-policy.json" --out-json "$NTMP/o27.json" --out-md "$NTMP/o27.md" > "$TMP/gen.log" 2>&1
rc=$?
[ "$rc" -eq 0 ] || fail "modelled drop table: expected generator exit 0, got $rc ($(cat "$TMP/gen.log"))"
grep -q "planted_retired" "$TMP/o27.json" && fail "modelled drop table: the dropped table stayed in the budget"
grep -q "planted_secret" "$TMP/o27.json" && fail "modelled drop table: a column of the dropped table stayed in the budget"
echo "ok   [DROP TABLE IF EXISTS app.<name>]: modelled, generator exit 0, table and columns gone from the budget"

# -- red 28: two named CHECK constraints in one ALTER stay refused ----------------------------------
# The parser models one statement action. A greedy expression matcher must not swallow the comma and
# make a second constraint disappear from the count.
scratch "$TMP/root28"
printf 'ALTER TABLE app.%s ADD CONSTRAINT planted_first CHECK (%s IS NOT NULL), ADD CONSTRAINT planted_second CHECK (%s IS NOT NULL);\n' "$LIVE_TABLE" "$LIVE_COLUMN" "$LIVE_COLUMN" > "$TMP/root28/backend/migrations/9999_planted.sql"
expect_gate "two check constraints in one alter" 1 "only one named CHECK" --root "$TMP/root28" --policy "$TMP/root28/docs/admin-console/exposure-policy.json"
echo "ok   [two named CHECK constraints in one ALTER TABLE]: red through the gate, exit 1, refused"

# -- red 29: an unnamed CHECK constraint stays refused ------------------------------------------------
scratch "$TMP/root29"
printf 'ALTER TABLE app.%s ADD CHECK (%s IS NOT NULL);\n' "$LIVE_TABLE" "$LIVE_COLUMN" > "$TMP/root29/backend/migrations/9999_planted.sql"
expect_gate "unnamed check constraint" 1 "named CHECK constraint shapes" --root "$TMP/root29" --policy "$TMP/root29/docs/admin-console/exposure-policy.json"
echo "ok   [unnamed CHECK constraint]: red through the gate, exit 1, refused"

# -- red 30: a named non-CHECK constraint stays refused ----------------------------------------------
scratch "$TMP/root30"
printf 'ALTER TABLE app.%s ADD CONSTRAINT planted_unique UNIQUE (%s);\n' "$LIVE_TABLE" "$LIVE_COLUMN" > "$TMP/root30/backend/migrations/9999_planted.sql"
expect_gate "named unique constraint" 1 "named CHECK constraint shapes" --root "$TMP/root30" --policy "$TMP/root30/docs/admin-console/exposure-policy.json"
echo "ok   [named UNIQUE constraint]: red through the gate, exit 1, refused"

# -- green 31: one named nested CHECK with NOT VALID is modelled -------------------------------------
scratch "$TMP/root31"
printf "ALTER TABLE app.%s ADD CONSTRAINT planted_check_valid CHECK (((%s IS NULL) OR (%s IS NOT NULL)) AND ('quoted ) text' <> '')) NOT VALID;\n" "$LIVE_TABLE" "$LIVE_COLUMN" "$LIVE_COLUMN" > "$TMP/root31/backend/migrations/9999_planted.sql"
node "$GEN" --root "$NTMP/root31" --policy "$NTMP/root31/docs/admin-console/exposure-policy.json" --out-json "$NTMP/o31.json" --out-md "$NTMP/o31.md" > "$TMP/gen.log" 2>&1
rc=$?
[ "$rc" -eq 0 ] || fail "named nested CHECK: expected generator exit 0, got $rc ($(cat "$TMP/gen.log"))"
echo "ok   [one named nested CHECK constraint with NOT VALID]: modelled, generator exit 0"

# -- green: the real tree ------------------------------------------------------------------------------------
expect_gate "real tree" 0 "byte for byte"
echo "ok   [real tree]: green"

echo "SELFTEST PASS: twenty-seven refusal paths seen red, four ignored-or-modelled mutations seen green, green run byte-matches the committed budget."
