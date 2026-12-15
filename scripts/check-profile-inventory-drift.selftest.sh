#!/usr/bin/env bash
# Selftest for check-profile-inventory-drift.sh: watch every refusal path go red before
# trusting a green run (AGENTS.md rule 6 - a gate never seen red proves nothing).
#
#   red 1 (exit 1): one committed row's provenance is edited -> DRIFT, named as drift. This is
#                   the mutation the profile track fears most: a typed string relabelled as a
#                   chain fact, quietly, in the document the design is read from.
#   red 2 (exit 1): a fake field is added to a scratch copy  -> DRIFT.
#   red 3 (exit 1): a quoted row table is planted in the generator -> hand-written row scan.
#   red 4 (exit 1): an UNQUOTED object-key row table is planted -> the bare-word scan.
#   red 5 (exit 1): a field name appears only in a comment, bare -> the bare-word scan.
#   red 6 (exit 1): a character-decoder disguise is planted -> the disguise-machinery scan.
#   red 7 (exit 2): the committed inventory is missing        -> CANNOT VERIFY, never a pass.
#   red 8 (exit 2): the generator cannot see its sources      -> CANNOT VERIFY, nothing emitted.
#   red 9 (exit 1): one ALTER adds two columns                 -> refuses rather than losing one.
#   red 10 (exit 1): lowercase multi-action ALTER              -> the same refusal, case-insensitive.
#   red 11 (exit 1): lowercase and shorthand DDL precede rename -> accepts both, refuses the mystery.
#   red 12 (exit 1): procedural EXECUTE builds schema DDL       -> dynamic SQL is not guessed.
#   red 13 (exit 1): CREATE UNLOGGED TABLE                      -> unsupported relation form.
#   red 14 (exit 1): CREATE FOREIGN TABLE                       -> unsupported relation form.
#   red 15 (exit 1): two CREATE columns share one line          -> refuses before either can vanish.
#   red 16 (exit 1): lowercase UPDATE has a malformed SET       -> case-insensitive writer refusal.
#   red 17 (exit 1): valid lowercase UPDATE precedes no-WHERE   -> consumes one, refuses the other.
#   green:          the real tree passes.
set -u
HERE="$(cd "$(dirname "$0")/.." && pwd)"
GATE="$HERE/scripts/check-profile-inventory-drift.sh"
GEN="$HERE/scripts/generate-profile-field-inventory.mjs"
INVENTORY="$HERE/docs/profile/field-inventory.json"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
fail() { echo "SELFTEST FAIL: $1"; exit 1; }
[ -f "$INVENTORY" ] || fail "no committed inventory to mutate; generate and commit it first"

# Paths handed to node must be visible to node (POSIX mktemp paths are not, on Windows).
NTMP="$TMP"
command -v cygpath >/dev/null 2>&1 && NTMP="$(cygpath -m "$TMP")"

# The planted names come from the inventory, so this selftest never names a table or column.
first_table=$(node -e 'const inv=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")); console.log(inv.tables[0].table + " " + inv.tables[0].columns[0].column)' "$INVENTORY")
tbl=${first_table% *}
col=${first_table#* }

# -- red 1: edit one committed row's provenance ------------------------------------------------
# Relabel the first user-supplied column as chain-derived in a copy. The regeneration cannot
# reproduce the edit, so the gate must report DRIFT with exit 1.
node -e '
const fs = require("fs");
const inv = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
let done = false;
for (const t of inv.tables) for (const c of t.columns) {
  if (!done && c.provenance === inv.trust_order_most_to_least[3]) { c.provenance = inv.trust_order_most_to_least[0]; done = true; }
}
if (!done) { console.error("no user-supplied column to relabel"); process.exit(9); }
fs.writeFileSync(process.argv[2], JSON.stringify(inv, null, 2) + "\n");
' "$INVENTORY" "$NTMP/edited-row.json" || fail "could not build the edited-row copy"
out=$(bash "$GATE" --inventory "$TMP/edited-row.json" 2>&1)
rc=$?
[ "$rc" -eq 1 ] || fail "edited row: expected exit 1, got $rc ($out)"
echo "$out" | grep -q "DRIFT" || fail "edited row: refusal must name DRIFT"
echo "ok   [edited committed row: user-supplied relabelled as chain-derived]: red, exit 1, named as drift"

# -- red 2: add a fake field to a scratch copy -------------------------------------------------
node -e '
const fs = require("fs");
const inv = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
const t = inv.tables[0];
t.columns.push({ column: "figment", sql_type: "text", not_null: false, default_sql: null, primary_key: false,
  declared_in: t.declared_in, sql_comment: null, provenance: inv.trust_order_most_to_least[0],
  trust_label: "planted", has_writer: false, write_paths: [] });
t.column_count += 1;
inv.summary.column_count += 1;
fs.writeFileSync(process.argv[2], JSON.stringify(inv, null, 2) + "\n");
' "$INVENTORY" "$NTMP/fake-field.json" || fail "could not build the fake-field copy"
out=$(bash "$GATE" --inventory "$TMP/fake-field.json" 2>&1)
rc=$?
[ "$rc" -eq 1 ] || fail "fake field: expected exit 1, got $rc ($out)"
echo "$out" | grep -q "DRIFT" || fail "fake field: refusal must name DRIFT"
echo "ok   [fake field planted]: red, exit 1, named as drift"

# -- red 3: plant a quoted hand-written row table in the generator -----------------------------
# The planted line is inert (never executed) and the copy still regenerates byte-identically,
# so ONLY the canary source-scan can catch it.
cp "$GEN" "$TMP/gen-planted.mjs"
printf '\nconst HAND_WRITTEN_ROWS = ["%s", "%s"];\n' "$tbl" "$col" >> "$TMP/gen-planted.mjs"
out=$(bash "$GATE" --generator "$TMP/gen-planted.mjs" 2>&1)
rc=$?
[ "$rc" -eq 1 ] || fail "planted table: expected exit 1, got $rc ($out)"
echo "$out" | grep -q "hand-written row" || fail "planted table: refusal must name the hand-written row scan"
echo "ok   [quoted row table planted]: red, exit 1, caught by the canary scan"

# -- red 4: plant an UNQUOTED object-key row table (the natural JavaScript shape) --------------
cp "$GEN" "$TMP/gen-keys.mjs"
printf '\nconst HAND_ROWS = { %s: { %s: 1 } };\n' "$tbl" "$col" >> "$TMP/gen-keys.mjs"
out=$(bash "$GATE" --generator "$TMP/gen-keys.mjs" 2>&1)
rc=$?
[ "$rc" -eq 1 ] || fail "unquoted keys: expected exit 1, got $rc ($out)"
echo "$out" | grep -q "hand-written row" || fail "unquoted keys: refusal must name the hand-written row scan"
echo "ok   [unquoted object-key row table planted]: red, exit 1, caught by the bare-word scan"

# -- red 5: a field name appears only in a comment, bare ----------------------------------------
cp "$GEN" "$TMP/gen-comment.mjs"
printf '\n// the %s row is selected by position below\n' "$col" >> "$TMP/gen-comment.mjs"
out=$(bash "$GATE" --generator "$TMP/gen-comment.mjs" 2>&1)
rc=$?
[ "$rc" -eq 1 ] || fail "bare comment: expected exit 1, got $rc ($out)"
echo "$out" | grep -q "bare word" || fail "bare comment: refusal must name the bare-word rule"
echo "ok   [bare field name in a comment]: red, exit 1, caught by the bare-word scan"

# -- red 6: a character-decoder disguise ---------------------------------------------------------
cp "$GEN" "$TMP/gen-decoder.mjs"
printf '\nconst HIDDEN = String.fromCharCode(120);\n' >> "$TMP/gen-decoder.mjs"
out=$(bash "$GATE" --generator "$TMP/gen-decoder.mjs" 2>&1)
rc=$?
[ "$rc" -eq 1 ] || fail "decoder disguise: expected exit 1, got $rc ($out)"
echo "$out" | grep -q "disguised" || fail "decoder disguise: refusal must name the disguise scan"
echo "ok   [character-decoder disguise planted]: red, exit 1, caught by the disguise-machinery scan"

# -- red 7: the committed inventory is missing -------------------------------------------------
out=$(bash "$GATE" --inventory "$TMP/not-there.json" 2>&1)
rc=$?
[ "$rc" -eq 2 ] || fail "missing inventory: expected exit 2, got $rc ($out)"
echo "$out" | grep -q "CANNOT VERIFY" || fail "missing inventory: refusal must say CANNOT VERIFY"
echo "ok   [inventory missing]: red, exit 2, cannot verify"

# -- red 8: the generator cannot see its sources -----------------------------------------------
mkdir -p "$TMP/empty-root"
node "$GEN" --root "$NTMP/empty-root" --out "$NTMP/never-written.json" >/dev/null 2>&1
rc=$?
[ "$rc" -eq 2 ] || fail "empty root: expected generator exit 2, got $rc"
[ ! -f "$TMP/never-written.json" ] || fail "empty root: the generator must not emit an inventory built from nothing"
echo "ok   [sources missing]: generator red, exit 2, nothing emitted"

# -- red 9: a multi-action ALTER TABLE must not lose its second column --------------------------
# Use a scratch source tree so the canary exercises the real schema parser without changing the
# working tree. The table name comes from the inventory and the planted column names are unique.
mkdir -p "$TMP/multi-root/backend"
cp -R "$HERE/backend/src" "$TMP/multi-root/backend/src" || fail "multi-action: could not copy backend sources"
cp -R "$HERE/backend/migrations" "$TMP/multi-root/backend/migrations" || fail "multi-action: could not copy migrations"
cp -R "$HERE/deploy" "$TMP/multi-root/deploy" || fail "multi-action: could not copy operator sources"
printf 'ALTER TABLE app.%s ADD COLUMN IF NOT EXISTS parser_probe_one text, ADD COLUMN IF NOT EXISTS parser_probe_two text;\n' "$tbl" > "$TMP/multi-root/backend/migrations/9999_multi_action_canary.sql"
NMULTI_ROOT="$TMP/multi-root"
NMULTI_OUT="$TMP/multi-action.json"
if command -v cygpath >/dev/null 2>&1; then
  NMULTI_ROOT="$(cygpath -m "$NMULTI_ROOT")"
  NMULTI_OUT="$(cygpath -m "$NMULTI_OUT")"
fi
out=$(node "$GEN" --root "$NMULTI_ROOT" --out "$NMULTI_OUT" 2>&1)
rc=$?
[ "$rc" -eq 1 ] || fail "multi-action: expected generator exit 1, got $rc ($out)"
echo "$out" | grep -q "multi-action ALTER TABLE" || fail "multi-action: refusal must name the unsupported shape"
[ ! -f "$TMP/multi-action.json" ] || fail "multi-action: the generator must not emit a partial inventory"
echo "ok   [two columns in one ALTER TABLE]: generator red, exit 1, no partial inventory"

# -- red 10: lowercase schema keywords must take the same refusal path --------------------------
rm "$TMP/multi-root/backend/migrations/9999_multi_action_canary.sql"
printf 'alter table app.%s add column if not exists parser_probe_lower_one text, add column if not exists parser_probe_lower_two text;\n' "$tbl" > "$TMP/multi-root/backend/migrations/9997_lowercase_multi.sql"
out=$(node "$GEN" --root "$NMULTI_ROOT" --out "$NMULTI_OUT" 2>&1)
rc=$?
[ "$rc" -eq 1 ] || fail "lowercase multi-action: expected generator exit 1, got $rc ($out)"
echo "$out" | grep -q "multi-action ALTER TABLE" || fail "lowercase multi-action: refusal must be case-insensitive"
[ ! -f "$TMP/multi-action.json" ] || fail "lowercase multi-action: the generator must not emit a partial inventory"
echo "ok   [lowercase multi-action ALTER TABLE]: generator red, exit 1, no partial inventory"

# -- red 11: accepted lowercase and omitted-COLUMN forms must reach the mystery ALTER -----------
# Each accepted statement sorts before the mystery. If any one is silently skipped or refused,
# the reported migration differs and this canary fails before its expected final refusal.
rm "$TMP/multi-root/backend/migrations/9997_lowercase_multi.sql"
cat > "$TMP/multi-root/backend/migrations/9996_lowercase_create.sql" <<'SQL'
create table if not exists app.parser_probe_table (
    parser_probe_value text
);
SQL
printf 'alter table app.%s add column if not exists parser_probe_lower text;\n' "$tbl" > "$TMP/multi-root/backend/migrations/9997_lowercase_add.sql"
printf 'ALTER TABLE app.%s ADD IF NOT EXISTS parser_probe_omitted text /* inline parser note */;\n' "$tbl" > "$TMP/multi-root/backend/migrations/9998_omitted_column.sql"
printf 'ALTER TABLE app.%s RENAME COLUMN parser_probe_lower TO parser_probe_renamed;\n' "$tbl" > "$TMP/multi-root/backend/migrations/9999_mystery_alter.sql"
out=$(node "$GEN" --root "$NMULTI_ROOT" --out "$NMULTI_OUT" 2>&1)
rc=$?
[ "$rc" -eq 1 ] || fail "mystery ALTER: expected generator exit 1, got $rc ($out)"
echo "$out" | grep -q "9999_mystery_alter.sql" || fail "mystery ALTER: lowercase CREATE/ALTER and omitted COLUMN must be consumed first ($out)"
echo "$out" | grep -q "unmodelled ALTER TABLE action" || fail "mystery ALTER: refusal must name the unmodelled action"
[ ! -f "$TMP/multi-action.json" ] || fail "mystery ALTER: the generator must not emit a partial inventory"
echo "ok   [lowercase CREATE/ALTER, omitted COLUMN, then mystery ALTER]: accepted forms consumed, mystery red, exit 1"

# -- red 12: dynamic schema DDL cannot be inventoried statically --------------------------------
rm "$TMP/multi-root/backend/migrations/9996_lowercase_create.sql" \
   "$TMP/multi-root/backend/migrations/9997_lowercase_add.sql" \
   "$TMP/multi-root/backend/migrations/9998_omitted_column.sql" \
   "$TMP/multi-root/backend/migrations/9999_mystery_alter.sql"
printf "DO \$\$ BEGIN EXECUTE 'ALTER TABLE app.%s ADD COLUMN parser_dynamic text'; END \$\$;\n" "$tbl" > "$TMP/multi-root/backend/migrations/9999_dynamic_ddl.sql"
out=$(node "$GEN" --root "$NMULTI_ROOT" --out "$NMULTI_OUT" 2>&1)
rc=$?
[ "$rc" -eq 1 ] || fail "dynamic DDL: expected generator exit 1, got $rc ($out)"
echo "$out" | grep -q "dynamic SQL EXECUTE" || fail "dynamic DDL: refusal must name EXECUTE"
[ ! -f "$TMP/multi-action.json" ] || fail "dynamic DDL: the generator must not emit a partial inventory"
echo "ok   [procedural EXECUTE schema DDL]: generator red, exit 1, no partial inventory"

# -- red 13: unlogged tables are an unsupported relation form ----------------------------------
rm "$TMP/multi-root/backend/migrations/9999_dynamic_ddl.sql"
cat > "$TMP/multi-root/backend/migrations/9999_unlogged_table.sql" <<'SQL'
CREATE UNLOGGED TABLE app.parser_unlogged_table (
    parser_probe_value text
);
SQL
out=$(node "$GEN" --root "$NMULTI_ROOT" --out "$NMULTI_OUT" 2>&1)
rc=$?
[ "$rc" -eq 1 ] || fail "unlogged table: expected generator exit 1, got $rc ($out)"
echo "$out" | grep -q "unsupported CREATE TABLE relation form" || fail "unlogged table: refusal must name the unsupported relation form"
[ ! -f "$TMP/multi-action.json" ] || fail "unlogged table: the generator must not emit a partial inventory"
echo "ok   [CREATE UNLOGGED TABLE]: generator red, exit 1, no partial inventory"

# -- red 14: foreign tables are an unsupported relation form -----------------------------------
rm "$TMP/multi-root/backend/migrations/9999_unlogged_table.sql"
cat > "$TMP/multi-root/backend/migrations/9999_foreign_table.sql" <<'SQL'
CREATE FOREIGN TABLE app.parser_foreign_table (
    parser_probe_value text
) SERVER parser_probe_server;
SQL
out=$(node "$GEN" --root "$NMULTI_ROOT" --out "$NMULTI_OUT" 2>&1)
rc=$?
[ "$rc" -eq 1 ] || fail "foreign table: expected generator exit 1, got $rc ($out)"
echo "$out" | grep -q "unsupported CREATE TABLE relation form" || fail "foreign table: refusal must name the unsupported relation form"
[ ! -f "$TMP/multi-action.json" ] || fail "foreign table: the generator must not emit a partial inventory"
echo "ok   [CREATE FOREIGN TABLE]: generator red, exit 1, no partial inventory"

# -- red 15: same-line CREATE columns may not collapse into one definition ---------------------
rm "$TMP/multi-root/backend/migrations/9999_foreign_table.sql"
cat > "$TMP/multi-root/backend/migrations/9999_same_line_columns.sql" <<'SQL'
CREATE TABLE app.parser_same_line_table (
    parser_first text, parser_second bigint
);
SQL
out=$(node "$GEN" --root "$NMULTI_ROOT" --out "$NMULTI_OUT" 2>&1)
rc=$?
[ "$rc" -eq 1 ] || fail "same-line columns: expected generator exit 1, got $rc ($out)"
echo "$out" | grep -q "multiple CREATE TABLE column items on one line" || fail "same-line columns: refusal must name the unsafe layout"
[ ! -f "$TMP/multi-action.json" ] || fail "same-line columns: the generator must not emit a partial inventory"
echo "ok   [two CREATE columns on one line]: generator red, exit 1, no partial inventory"

# -- red 16: lowercase migration writes must be parsed case-insensitively ----------------------
rm "$TMP/multi-root/backend/migrations/9999_same_line_columns.sql"
printf 'update app.%s set parser_bad_assignment where true;\n' "$tbl" > "$TMP/multi-root/backend/migrations/9999_lowercase_bad_update.sql"
out=$(node "$GEN" --root "$NMULTI_ROOT" --out "$NMULTI_OUT" 2>&1)
rc=$?
[ "$rc" -eq 1 ] || fail "lowercase UPDATE: expected generator exit 1, got $rc ($out)"
echo "$out" | grep -q "unreadable UPDATE assignment" || fail "lowercase UPDATE: refusal must name the malformed assignment"
[ ! -f "$TMP/multi-action.json" ] || fail "lowercase UPDATE: the generator must not emit a partial inventory"
echo "ok   [lowercase UPDATE with malformed SET]: generator red, exit 1, no partial inventory"

# -- red 17: consume a valid lowercase UPDATE, then refuse an unbounded one ---------------------
rm "$TMP/multi-root/backend/migrations/9999_lowercase_bad_update.sql"
printf 'update app.%s set %s = %s where true;\n' "$tbl" "$col" "$col" > "$TMP/multi-root/backend/migrations/9998_lowercase_update.sql"
printf 'UPDATE app.%s SET %s = %s;\n' "$tbl" "$col" "$col" > "$TMP/multi-root/backend/migrations/9999_no_where_update.sql"
out=$(node "$GEN" --root "$NMULTI_ROOT" --out "$NMULTI_OUT" 2>&1)
rc=$?
[ "$rc" -eq 1 ] || fail "no-WHERE UPDATE: expected generator exit 1, got $rc ($out)"
echo "$out" | grep -q "9999_no_where_update.sql" || fail "no-WHERE UPDATE: the valid lowercase writer must be consumed first ($out)"
echo "$out" | grep -q "UPDATE without WHERE" || fail "no-WHERE UPDATE: refusal must name the unbounded write"
[ ! -f "$TMP/multi-action.json" ] || fail "no-WHERE UPDATE: the generator must not emit a partial inventory"
echo "ok   [lowercase UPDATE then no-WHERE UPDATE]: first consumed, unbounded writer red, exit 1"

# -- green: the real tree ----------------------------------------------------------------------
out=$(bash "$GATE" 2>&1)
rc=$?
[ "$rc" -eq 0 ] || fail "real tree: expected exit 0, got $rc ($out)"
echo "$out" | grep -q "byte for byte" || fail "real tree: the pass line is missing"
echo "ok   [real tree]: green"

echo "SELFTEST PASS: seventeen refusal paths seen red, green run byte-matches the committed inventory."
