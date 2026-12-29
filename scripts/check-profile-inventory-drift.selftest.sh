#!/usr/bin/env bash
# Selftest for check-profile-inventory-drift.sh: watch every refusal path go red before
# trusting a green run (the check rule - a gate never seen red proves nothing).
#
# red 1 (exit 1): one committed row's provenance is edited -> DRIFT, named as drift. This is
# the mutation the profile track fears most: a typed string relabelled as a
#                   chain fact, quietly, in the document the design is read from.
# red 2 (exit 1): a fake field is added to a scratch copy -> DRIFT.
# red 3 (exit 1): a quoted row table is planted in the generator -> hand-written row scan.
# red 4 (exit 1): an UNQUOTED object-key row table is planted -> the bare-word scan.
# red 5 (exit 1): a field name appears only in a comment, bare -> the bare-word scan.
# red 6 (exit 1): a character-decoder disguise is planted -> the disguise-machinery scan.
# red 7 (exit 2): the committed inventory is missing -> CANNOT VERIFY, never a pass.
# red 8 (exit 2): the generator cannot see its sources -> CANNOT VERIFY, nothing emitted.
# red 9 (exit 1): one ALTER adds two columns -> refuses rather than losing one.
# red 10 (exit 1): lowercase multi-action ALTER -> the same refusal, case-insensitive.
# red 11 (exit 1): lowercase and shorthand DDL precede rename -> accepts both, refuses the mystery.
# red 12 (exit 1): procedural EXECUTE builds schema DDL -> dynamic SQL is not guessed.
# red 13 (exit 1): CREATE UNLOGGED TABLE -> unsupported relation form.
# red 14 (exit 1): CREATE FOREIGN TABLE -> unsupported relation form.
# red 15 (exit 1): two CREATE columns share one line -> refuses before either can vanish.
# red 16 (exit 1): lowercase UPDATE has a malformed SET -> case-insensitive writer refusal.
# red 17 (exit 1): valid lowercase UPDATE precedes no-WHERE -> consumes one, refuses the other.
# red 18-22: orphan or dropped CHECK, unsupported startup DDL, malformed columns or unknown bulk bind.
# red 23-24: undeclared target in an aliased INSERT or conflict update.
# green: nested startup SQL, bulk bind mapping, test-only SQL exclusion and the real tree.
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

# Use the same copied sources and prove that each refusal produces no partial output.
rm "$TMP/multi-root/backend/migrations/9998_lowercase_update.sql" \
   "$TMP/multi-root/backend/migrations/9999_no_where_update.sql"
refuse_source() {
  local label="$1" needle="$2" out rc
  out=$(node "$GEN" --root "$NMULTI_ROOT" --out "$NMULTI_OUT" 2>&1)
  rc=$?
  [ "$rc" -eq 1 ] || fail "$label: expected exit 1, got $rc ($out)"
  echo "$out" | grep -q "$needle" || fail "$label: expected '$needle' ($out)"
  [ ! -f "$TMP/multi-action.json" ] || fail "$label: generator emitted a partial inventory"
  echo "ok   [$label]: generator red, exit 1, no partial inventory"
}
CHECK_SQL="$TMP/multi-root/backend/migrations/9999_check.sql"
printf 'ALTER TABLE app.%s VALIDATE CONSTRAINT missing_probe;\n' "$tbl" > "$CHECK_SQL"
refuse_source 'orphan validation' 'validates unknown CHECK'
printf 'ALTER TABLE app.%s ADD CONSTRAINT dropped_probe CHECK ((true)) NOT VALID;\n' "$tbl" > "$CHECK_SQL"
printf 'ALTER TABLE app.%s DROP CONSTRAINT IF EXISTS dropped_probe;\n' "$tbl" >> "$CHECK_SQL"
printf 'ALTER TABLE app.%s VALIDATE CONSTRAINT dropped_probe;\n' "$tbl" >> "$CHECK_SQL"
refuse_source 'validation after drop' 'validates unknown CHECK'
rm "$CHECK_SQL"

mkdir -p "$TMP/multi-root/backend/src/parser_probe"
PROBE="$TMP/multi-root/backend/src/parser_probe/runtime.rs"
cat > "$PROBE" <<'RUST'
const DDL: &str = "CREATE UNLOGGED TABLE app.ignored_probe (
    one text
)";
RUST
refuse_source 'unsupported startup relation' 'unsupported CREATE TABLE relation form'
cat > "$PROBE" <<'RUST'
const DDL: &str = "CREATE TABLE IF NOT EXISTS app.ci_temp (
    one text, two bigint
)";
RUST
refuse_source 'two startup columns sharing a line' 'multiple CREATE TABLE column items on one line'
cat > "$PROBE" <<'RUST'
const DDL: &str = "CREATE TABLE IF NOT EXISTS app.ci_temp (
    one text,
    two bigint
)";
#[cfg(test)]
mod tests {
    mod only_test;
    const BAD: &str = "CREATE TABLE app.ignore_test (
        one text, two bigint
    )";
}
// An aliased receipt can write the same column at insertion and from a
// distinct bind during conflict resolution. Preserve both origins.
async fn direct_write(raw: String) {
    sqlx::query_as::<_, (String,)>(
        "INSERT INTO app.ci_temp AS dst (one, two) VALUES ($1, $2)
         ON CONFLICT (two) DO UPDATE SET one = COALESCE(EXCLUDED.one, $3)
         WHERE dst.two=EXCLUDED.two RETURNING one",
    ).bind("initial").bind(5).bind(raw);
}
pub const UPSERT_PROBE: &str = "INSERT INTO app.ci_temp AS dst (one, two)
    VALUES ($1, $2) ON CONFLICT (two) DO UPDATE SET two=LENGTH(EXCLUDED.one) RETURNING one";
async fn delegated_write(raw: String) {
    sqlx::query_as::<_, (Option<String>,)>(UPSERT_PROBE)
        .bind(raw).bind(17);
}
async fn local_write(raw: String) {
    let stmt = "UPDATE app.ci_temp AS dst SET one = $1 WHERE dst.two = $2 RETURNING two";
    sqlx::query_as::<_, (Option<i64>,)>(stmt).bind(raw).bind(4);
}
fn values_fixture(second: i64) {
    sqlx::query("INSERT INTO app.ci_temp (one, two) VALUES ('can''t,)write', $1)")
        .bind(second);
}
fn fixture(first: &[String], second: &[i64]) {
    sqlx::query("UPDATE app.ci_temp a SET two=o.missing FROM unnest($1::text[], $2::bigint[]) AS o(a, b) WHERE a.one=o.a")
        .bind(first)
        .bind(second);
}
// rustfmt may add braces to a closure inside the expression being matched.
fn probe_router() {
    Router::new().route("/probe", post(trace_probe));
}
async fn trace_probe(Json(payload): Json<String>) {
    direct_write(payload.clone()).await;
    delegated_write(payload.clone()).await;
    local_write(payload.clone()).await;
    split_probe(payload.clone()).await;
    scalar_probe(payload).await;
}
async fn scalar_probe(arg: String) {
    let item = match tokio::task::spawn_blocking(move || {
        arg
    }).await {
        Ok(v) => v,
        Err(_) => return,
    };
    sqlx::query("INSERT INTO app.ci_temp (one) VALUES ($1)").bind(item);
}
async fn split_probe(arg: String) {
    let (label, amount) = match Some(1).map(|n| { n + 1 }) {
        Some(_) => (arg, 42),
        None => return,
    };
    sqlx::query("INSERT INTO app.ci_temp (one, two) VALUES ($1, $2)")
        .bind(label)
        .bind(amount);
}
RUST
mkdir -p "$TMP/multi-root/backend/src/parser_probe/runtime/tests"
cat > "$TMP/multi-root/backend/src/parser_probe/runtime/tests/only_test.rs" <<'RUST'
fn test_row() {
    sqlx::query("INSERT INTO app.ci_temp (one) VALUES ($1)").bind("test");
}
RUST
cat > "$TMP/multi-root/backend/src/parser_probe/separate.rs" <<'RUST'
const UPSERT_PROBE: &str = "UPDATE app.ci_temp SET one=$1 WHERE two=$2 RETURNING one";
async fn local_const() {
    sqlx::query_as::<_, (String,)>(UPSERT_PROBE).bind("local").bind(6);
}
async fn qualified_const() {
    sqlx::query_as::<_, (String,)>(crate::parser_probe::runtime::UPSERT_PROBE).bind("imported").bind(8);
}
RUST
refuse_source 'unknown bulk-update alias' 'unknown UNNEST bind'
sed 's/two=o.missing/two=o.b/' "$PROBE" > "$PROBE.fixed" && mv "$PROBE.fixed" "$PROBE" || fail 'cannot repair the bulk update'
out=$(node "$GEN" --root "$NMULTI_ROOT" --out "$NMULTI_OUT" 2>&1)
rc=$?
[ "$rc" -eq 0 ] || fail "startup source: expected exit 0, got $rc ($out)"
node -e '
  const inv = require(process.argv[1]);
  const table = inv.tables.find(t => t.table === "ci_temp");
  const path = table?.columns.find(c => c.column === "two")?.write_paths;
  if (inv.tables.some(t => t.table === "ignore_test") || table?.columns.length !== 2 ||
      !path?.some(w => w.writer.endsWith("runtime.rs::values_fixture") && w.value === "$1 <- second") ||
      !path?.some(w => w.writer.endsWith("runtime.rs::fixture") && w.value === "$2 <- second")) process.exit(1);
' "$NMULTI_OUT" || fail 'startup DDL or test exclusion failed, or a quoted INSERT or bulk UPDATE lost its bind'
echo "ok   [nested startup SQL, test-only exclusion, quoted INSERT and bulk positional bind]: green"

node -e '
  const table = require(process.argv[1]).tables.find(t => t.table === "ci_temp");
  const field = (column, fn) => table.columns.find(c => c.column === column).write_paths
    .find(w => w.writer.endsWith("runtime.rs::" + fn));
  for (const fn of ["scalar_probe", "split_probe"]) {
    const row = field("one", fn);
    if (!row?.reachable || row.provenance !== "user-supplied" || !row.resolution.includes("extractor:payload")) {
      console.error("braced closure lost the request origin", fn, row);
      process.exit(1);
    }
  }
  if (field("two", "split_probe")?.provenance !== "covex-derived") process.exit(1);
' "$NMULTI_OUT" || fail 'a closure before the match arms hid the request or conflated tuple elements'
echo "ok   [match over a braced closure preserves the scalar and tuple origins]: green"


node -e '
  const table = require(process.argv[1]).tables.find(t => t.table === "ci_temp");
  const paths = (column, fn) => table.columns.find(c => c.column === column).write_paths
    .filter(w => w.writer.endsWith("runtime.rs::" + fn));
  const supplied = w => w.reachable && w.provenance === "user-supplied" && w.value.includes("raw");
  const failures = [];
  if (!paths("one", "direct_write").some(w => w.value.startsWith("$1 <-")) ||
      !paths("one", "direct_write").some(supplied)) failures.push("direct conflict bind");
  if (!paths("one", "delegated_write").some(supplied) ||
      !paths("two", "delegated_write").some(supplied)) failures.push("delegated excluded field");
  if (!paths("one", "local_write").some(supplied)) failures.push("local query_as update");
  if (table.columns.some(c => c.write_paths.some(w => w.writer.includes("only_test")))) failures.push("nested test-only module");
  for (const [fn, expected] of [["local_const", "update"], ["qualified_const", "insert"]]) {
    const rows = table.columns.flatMap(c => c.write_paths.filter(w => w.writer.endsWith("separate.rs::" + fn)));
    if (!rows.length || rows.some(w => w.statement !== expected)) failures.push("ambiguous SQL reference " + fn);
  }
  if (failures.length) throw Error(failures.join(", "));
' "$NMULTI_OUT" || fail 'aliased or delegated SQL write evidence lost'
echo "ok   [aliased inserts, conflict and delegated update binds, nested test-only module]: green"

rm "$TMP/multi-action.json"
cat >> "$PROBE" <<'RUST'
async fn wrong_column() {
    sqlx::query("INSERT INTO app.ci_temp AS d (one, unknown) VALUES ($1,$2)").bind("ok").bind(3);
}
RUST
refuse_source 'unknown aliased write column' 'which the schema does not declare'

sed '/^async fn wrong_column()/,$d' "$PROBE" > "$PROBE.fixed" && mv "$PROBE.fixed" "$PROBE" || fail 'cannot restore writer probe'
cat >> "$PROBE" <<'RUST'
async fn wrong_target() {
    sqlx::query("INSERT INTO app.ci_temp AS d (one,two) VALUES ($1,$2)
                 ON CONFLICT (two) DO UPDATE SET unknown=EXCLUDED.unknown")
        .bind("ok").bind(3);
}
RUST
refuse_source 'unknown conflict target' 'which the schema does not declare'

# -- green: the real tree ----------------------------------------------------------------------
out=$(bash "$GATE" 2>&1)
rc=$?
[ "$rc" -eq 0 ] || fail "real tree: expected exit 0, got $rc ($out)"
echo "$out" | grep -q "byte for byte" || fail "real tree: the pass line is missing"
echo "ok   [real tree]: green"

echo "SELFTEST PASS: twenty-four refusal paths seen red, green run byte-matches the committed inventory."
