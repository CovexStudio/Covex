#!/usr/bin/env bash
# Covex console-grants drift gate. deploy/pg-console-role.sql (the admin console's read-only
# Postgres role) is a GENERATED file: scripts/generate-console-grants.mjs emits it from the
# phase_1_grant_plan block of docs/admin-console/exposure-budget.json. This gate holds five
# promises:
#
#   0. THE FILE IS ABOUT THE CONSOLE ROLE. The role is read from the committed file's own
#      '-- role:' header and every other check is parameterised by it, so the header is compared
#      with the one role this file may grant (covex_console) before anything else runs. A header
#      naming another role would otherwise make a file that grants THAT role read as clean.
#   1. NO DRIFT. Regenerating from the committed budget, with the role named in the committed
#      file's own header, must reproduce the committed SQL byte for byte. A hand edit, a stale
#      file after the budget moved, or a generator change without a regeneration all land here
#      as exit 1.
#   2. NO WIDENING SHAPE, whatever the generator did. The committed SQL is scanned on its own:
#      the only GRANT lines allowed are `GRANT USAGE ON SCHEMA app TO <role>;` and
#      `GRANT SELECT (<columns>) ON app.<table> TO <role>;`. Any other GRANT (ON ALL TABLES, a
#      write privilege, ALL, a membership grant in either direction), any ALTER DEFAULT
#      PRIVILEGES, any ALTER ROLE, and a CREATE ROLE that is not NOLOGIN or that carries
#      SUPERUSER, CREATEDB, CREATEROLE, REPLICATION or BYPASSRLS is red. This scan runs BEFORE
#      the drift compare so a planted widening is named as what it is, not as drift.
#   3. THE SQL MATCHES THE BUDGET, statement by statement: every table in select_grants has
#      exactly one GRANT SELECT line with exactly the budget's column list in order; every
#      no_grant table appears in no GRANT line; no refused column appears in any GRANT line.
#   4. NO HAND-WRITTEN ROWS in the generator: it imports nothing but node builtins and carries
#      none of the budget's table or column names as a quoted literal or an object key (same
#      canary scan as scripts/check-exposure-budget-drift.sh, canaries extracted from the
#      committed budget so this script names none of them).
#
# Exit codes: 0 pass; 1 a header naming another role, drift, a widening shape, a budget
# mismatch, or a planted row; 2 cannot
# verify (missing node, budget, generator or committed SQL, a header without a role, or a
# committed file with no GRANT line at all - a file that grants nothing graded nothing).
#
#   scripts/check-console-grants-drift.sh [--sql FILE] [--budget FILE] [--generator FILE] [--root DIR]
#
# The overrides exist for the selftest, which feeds this gate mutated copies and demands red
# (AGENTS.md rule 6: a gate never seen red proves nothing).
set -uo pipefail
HERE="$(cd "$(dirname "$0")/.." && pwd)"

SQL="$HERE/deploy/pg-console-role.sql"
BUDGET="$HERE/docs/admin-console/exposure-budget.json"
GEN="$HERE/scripts/generate-console-grants.mjs"
ROOT="$HERE"
while [ $# -gt 0 ]; do
  [ $# -ge 2 ] || { echo "CANNOT VERIFY: $1 needs a value"; exit 2; }
  case "$1" in
    --sql) SQL="$2"; shift 2 ;;
    --budget) BUDGET="$2"; shift 2 ;;
    --generator) GEN="$2"; shift 2 ;;
    --root) ROOT="$2"; shift 2 ;;
    *) echo "CANNOT VERIFY: unknown argument $1"; exit 2 ;;
  esac
done

command -v node >/dev/null 2>&1 || { echo "CANNOT VERIFY: node is not available, so the grants cannot be regenerated"; exit 2; }
[ -f "$SQL" ] || { echo "CANNOT VERIFY: committed console grants missing: $SQL"; exit 2; }
[ -f "$BUDGET" ] || { echo "CANNOT VERIFY: budget missing: $BUDGET"; exit 2; }
[ -f "$GEN" ] || { echo "CANNOT VERIFY: generator missing: $GEN"; exit 2; }

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
to_node() { if command -v cygpath >/dev/null 2>&1; then cygpath -m "$1"; else printf '%s' "$1"; fi; }
NTMP="$(to_node "$TMP")"; NROOT="$(to_node "$ROOT")"; NBUDGET="$(to_node "$BUDGET")"; NGEN="$(to_node "$GEN")"
for v in "$NTMP" "$NROOT" "$NBUDGET" "$NGEN"; do
  [ -n "$v" ] || { echo "CANNOT VERIFY: a path conversion produced an empty string"; exit 2; }
done

# The committed file with CRLF normalized away: .gitattributes pins it to LF and the generator
# writes LF, so a CRLF checkout is the one difference that is not drift.
tr -d '\r' < "$SQL" > "$TMP/committed.sql"

# -- 0. the role, from the committed file's own header, AND it must be the one role ------------
# The header used to be believed on sight. It is the file's own claim about itself, and every
# check below is parameterised by it: the widening scan allows "GRANT SELECT (...) TO $ROLE", the
# regeneration is run with --role "$ROLE", and the byte compare then agrees with itself. A header
# reading "-- role: postgres" would therefore make a file that grants the superuser read as clean
# (hostile critic, 2026-09-07, A6). So the extracted name is compared with the one role this file
# is allowed to be about. EXPECT_ROLE is overridable for the selftest only.
EXPECT_ROLE="${EXPECT_ROLE:-covex_console}"
ROLE="$(sed -n 's/^-- nologin: \([a-z_][a-z0-9_]*\)$/\1/p' "$TMP/committed.sql" | head -1)"
[ -n "$ROLE" ] || { echo "CANNOT VERIFY: the committed file carries no '-- nologin: <name>' header, so nothing can be regenerated or graded"; exit 2; }
if [ "$ROLE" != "$EXPECT_ROLE" ]; then
  echo "CONSOLE GRANTS GATE RED: the committed file's header names role '$ROLE', but this file may only ever grant '$EXPECT_ROLE'. Every check in this gate is parameterised by that name, so a header naming another role (a superuser, the app's writer role) would make a file that grants it read as clean."
  exit 1
fi

# -- 1. the generator imports nothing but node builtins ----------------------------------------
imports="$(grep -nE '^[[:space:]]*import[[:space:]]' "$GEN" || true)"
bad_imports="$(printf '%s\n' "$imports" | grep -vE "from[[:space:]]+['\"]node:" | grep -v '^$' || true)"
if [ -n "$bad_imports" ]; then
  echo "CONSOLE GRANTS GATE RED: the generator imports something that is not a node builtin (rows could hide there):"
  echo "$bad_imports" | sed 's/^/  /'
  exit 1
fi

# -- 2. the widening scan over the COMMITTED SQL, comments stripped ----------------------------
grep -vE '^[[:space:]]*--' "$TMP/committed.sql" | grep -v '^[[:space:]]*$' > "$TMP/code.sql"
grant_lines="$(grep -nE '^[[:space:]]*GRANT\b' "$TMP/code.sql" || true)"
[ -n "$grant_lines" ] || { echo "CANNOT VERIFY: the committed file has no GRANT line at all, so this gate graded nothing"; exit 2; }
bad_grants="$(printf '%s\n' "$grant_lines" | grep -vE "^[0-9]+:GRANT USAGE ON SCHEMA app TO $ROLE;\$" | grep -vE "^[0-9]+:GRANT SELECT \([a-z_][a-z0-9_]*(, [a-z_][a-z0-9_]*)*\) ON app\.[a-z_][a-z0-9_]* TO $ROLE;\$" || true)"
if [ -n "$bad_grants" ]; then
  echo "CONSOLE GRANTS GATE RED: a GRANT line is not one of the two allowed shapes (USAGE on the schema, or a column-list SELECT on one app table to $ROLE). ON ALL TABLES, a write privilege, ALL, and membership in either direction are all refused here:"
  echo "$bad_grants" | sed 's/^/  /'
  exit 1
fi
if grep -nE '\bALTER DEFAULT PRIVILEGES\b' "$TMP/code.sql"; then
  echo "CONSOLE GRANTS GATE RED: ALTER DEFAULT PRIVILEGES would grant every future table on day one"
  exit 1
fi
if grep -nE '^[[:space:]]*ALTER ROLE\b' "$TMP/code.sql"; then
  echo "CONSOLE GRANTS GATE RED: ALTER ROLE has no place in this file"
  exit 1
fi
create_lines="$(grep -nE '\bCREATE ROLE\b' "$TMP/code.sql" || true)"
[ -n "$create_lines" ] || { echo "CANNOT VERIFY: the committed file creates no role"; exit 2; }
bad_create="$(printf '%s\n' "$create_lines" | grep -vE "CREATE ROLE $ROLE NOLOGIN;" || true)"
if [ -n "$bad_create" ]; then
  echo "CONSOLE GRANTS GATE RED: CREATE ROLE must be exactly 'CREATE ROLE $ROLE NOLOGIN;' (no LOGIN, no SUPERUSER, no CREATEDB, no CREATEROLE, no REPLICATION, no BYPASSRLS):"
  echo "$bad_create" | sed 's/^/  /'
  exit 1
fi
if grep -nE "\b(SUPERUSER|CREATEDB|CREATEROLE|REPLICATION|BYPASSRLS)\b" "$TMP/code.sql"; then
  echo "CONSOLE GRANTS GATE RED: a role attribute above NOLOGIN appears in the file"
  exit 1
fi
if grep -nE "^[[:space:]]*GRANT[[:space:]]+[a-z_][a-z0-9_]*[[:space:]]+TO\b" "$TMP/code.sql"; then
  echo "CONSOLE GRANTS GATE RED: a membership grant (GRANT <role> TO ...) appears in the file"
  exit 1
fi
# Statements other than the ones this file is made of are refused: nothing else belongs here.
# The DO block is matched line by line against the one shape the generator emits.
other="$(grep -vE "^GRANT |^REVOKE |^DO [$][$]$|^BEGIN$|^    IF NOT EXISTS \(SELECT 1 FROM pg_roles WHERE rolname = '$ROLE'\) THEN$|^        CREATE ROLE $ROLE NOLOGIN;$|^    END IF;$|^END$|^[$][$];$" "$TMP/code.sql" || true)"
if [ -n "$other" ]; then
  echo "CONSOLE GRANTS GATE RED: a statement that is not part of the generated shape appears in the file:"
  echo "$other" | sed 's/^/  /'
  exit 1
fi
revokes="$(grep -cE '^REVOKE ALL PRIVILEGES ON (ALL TABLES IN SCHEMA app|ALL SEQUENCES IN SCHEMA app|SCHEMA app) FROM '"$ROLE"';$' "$TMP/code.sql")"
other_revokes="$(grep -E '^REVOKE ' "$TMP/code.sql" | grep -vE '^REVOKE ALL PRIVILEGES ON (ALL TABLES IN SCHEMA app|ALL SEQUENCES IN SCHEMA app|SCHEMA app) FROM '"$ROLE"';$' || true)"
if [ -n "$other_revokes" ] || [ "$revokes" -ne 3 ]; then
  echo "CONSOLE GRANTS GATE RED: the REVOKE lines must be exactly the three converge lines (tables, sequences, schema) for $ROLE:"
  printf '%s\n' "$other_revokes" | sed 's/^/  /'
  exit 1
fi

# -- 3. regenerate from the budget and byte-compare ---------------------------------------------
node "$NGEN" --root "$NROOT" --budget "$NBUDGET" --role "$ROLE" --out "$NTMP/regenerated.sql" > "$TMP/gen.log" 2>&1
rc=$?
if [ "$rc" -eq 2 ]; then
  echo "CANNOT VERIFY: the generator refused (exit 2):"; sed 's/^/  /' "$TMP/gen.log"; exit 2
fi
if [ "$rc" -ne 0 ]; then
  echo "CONSOLE GRANTS GATE RED: the generator failed (exit $rc):"; sed 's/^/  /' "$TMP/gen.log"; exit 1
fi
[ -s "$TMP/regenerated.sql" ] || { echo "CANNOT VERIFY: the generator exited 0 but wrote nothing"; exit 2; }
if ! cmp -s "$TMP/committed.sql" "$TMP/regenerated.sql"; then
  echo "CONSOLE GRANTS GATE RED: DRIFT - regenerating from the budget does not reproduce the committed grants."
  echo "  committed: $SQL"
  echo "  first differences:"
  diff "$TMP/committed.sql" "$TMP/regenerated.sql" 2>/dev/null | head -12 | sed 's/^/    /'
  echo "  Fix: run 'node scripts/generate-console-grants.mjs' and commit the result together with"
  echo "  the budget change that moved it. Never edit the grants by hand."
  exit 1
fi

# -- 4. the SQL matches the budget, statement by statement --------------------------------------
cat > "$TMP/match.js" <<'JSEOF'
const fs = require("fs");
const b = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
const role = process.argv[4];
const plan = b.phase_1_grant_plan;
if (!plan) { console.log("CANNOT VERIFY: the budget carries no phase_1_grant_plan"); process.exit(2); }
const lines = fs.readFileSync(process.argv[3], "utf8").split("\n");
const grantRe = new RegExp("^GRANT SELECT \\(([^)]*)\\) ON app\\.([a-z_][a-z0-9_]*) TO " + role + ";$");
const seen = new Map();
for (const l of lines) {
  const m = grantRe.exec(l);
  if (!m) continue;
  if (seen.has(m[2])) { console.log("CONSOLE GRANTS GATE RED: table " + m[2] + " is granted twice"); process.exit(1); }
  seen.set(m[2], m[1].split(", "));
}
const want = plan.select_grants;
for (const [t, cols] of Object.entries(want)) {
  if (!seen.has(t)) { console.log("CONSOLE GRANTS GATE RED: the budget grants " + t + " but the SQL has no GRANT SELECT for it"); process.exit(1); }
  const have = seen.get(t);
  if (have.join(",") !== cols.join(",")) { console.log("CONSOLE GRANTS GATE RED: " + t + ": the SQL grants (" + have.join(", ") + ") but the budget says (" + cols.join(", ") + ")"); process.exit(1); }
}
for (const t of plan.no_grant) if (seen.has(t)) { console.log("CONSOLE GRANTS GATE RED: " + t + " is listed under no_grant and is granted"); process.exit(1); }
for (const t of seen.keys()) if (!(t in want)) { console.log("CONSOLE GRANTS GATE RED: the SQL grants " + t + ", which the budget does not grant"); process.exit(1); }
for (const r of plan.refusals_to_assert) if (r.table && r.column && (seen.get(r.table) || []).includes(r.column)) { console.log("CONSOLE GRANTS GATE RED: refused column " + r.table + "." + r.column + " is granted"); process.exit(1); }
if (seen.size === 0) { console.log("CANNOT VERIFY: no GRANT SELECT line parsed"); process.exit(2); }
console.log(seen.size + " table(s) granted exactly as the budget says, " + plan.no_grant.length + " granted nothing, " + plan.refusals_to_assert.length + " refusal(s) contradicted by no grant");
JSEOF
node "$NTMP/match.js" "$NBUDGET" "$NTMP/committed.sql" "$ROLE" > "$TMP/match.log" 2>&1
rc=$?
if [ "$rc" -ne 0 ]; then sed 's/^/  /' "$TMP/match.log"; exit "$rc"; fi
match="$(cat "$TMP/match.log")"

# -- 5. the generator holds no hand-written rows --------------------------------------------------
# Canaries come FROM the committed budget: every table name and every column name, each as a
# quoted-literal pattern and an object-key pattern. Identifiers carry no regex metacharacters.
cat > "$TMP/canaries.js" <<'JSEOF'
const fs = require("fs");
const b = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
const c = new Set();
for (const t of b.tables) { c.add(t.name); for (const col of t.columns) c.add(col.name); }
const q = String.fromCharCode(34) + String.fromCharCode(39) + String.fromCharCode(96);
for (const name of c) {
  console.log("[" + q + "]" + name + "[" + q + "]");
  console.log("(^|[^A-Za-z0-9_.])" + name + "[[:space:]]*:");
}
JSEOF
node "$NTMP/canaries.js" "$NBUDGET" > "$TMP/canaries.txt" || { echo "CANNOT VERIFY: canary extraction from the budget failed"; exit 2; }
[ -s "$TMP/canaries.txt" ] || { echo "CANNOT VERIFY: zero canaries extracted, so the source scan grades nothing"; exit 2; }
hits="$(grep -nE -f "$TMP/canaries.txt" "$GEN" || true)"
if [ -n "$hits" ]; then
  echo "CONSOLE GRANTS GATE RED: the generator contains hand-written row literals (zero are allowed):"
  echo "$hits" | head -10 | sed 's/^/  /'
  exit 1
fi
canaries=$(( $(wc -l < "$TMP/canaries.txt") / 2 ))

echo "OK: console grants match the budget byte for byte (role $ROLE; $match), every GRANT is a column-list SELECT or schema USAGE, and the generator carries none of the $canaries schema names as a literal or a key."
exit 0
