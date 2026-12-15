#!/usr/bin/env bash
# Covex exposure-budget drift gate. The admin console exposure budget
# (docs/admin-console/exposure-budget.json and .md) is a GENERATED document: every field row
# is parsed from backend/migrations/*.sql by scripts/generate-exposure-budget.mjs and
# classified by docs/admin-console/exposure-policy.json. This gate holds two promises:
#
#   1. NO DRIFT. Regenerating from the current tree must reproduce BOTH committed files byte
#      for byte. A hand edit, a stale budget after a migration or policy change, or a generator
#      change without a regeneration all land here as exit 1. A new column that the policy does
#      not classify, or a migration shape the parser does not model, makes the generator itself
#      refuse (exit 1), and that refusal is reported here as RED, so a field can never enter the
#      schema without a classification decision.
#   2. NO HAND-WRITTEN ROWS. The generator must not contain any table name or column name as a
#      quoted literal or as an object key, and it may import nothing but node builtins (so rows
#      cannot hide in a sibling module). The canary list is extracted from the committed budget
#      itself, so the scan grows with the schema and this script never names a canary verbatim.
#      The scan is a grep, not a parser: a name built by concatenation would pass it, which is
#      why the drift compare, not the scan, is the promise that matters; the scan is the cheap
#      first line.
#
# Exit codes: 0 pass; 1 drift, a planted row, or a generator refusal; 2 cannot verify (missing
# budget, missing node, or the generator itself refused with CANNOT VERIFY). Exit 2 is never a
# pass.
#
#   scripts/check-exposure-budget-drift.sh [--budget-json FILE] [--budget-md FILE]
#                                          [--generator FILE] [--policy FILE] [--root DIR]
#
# The overrides exist for the selftest, which feeds this gate mutated copies and demands red
# (AGENTS.md rule 6: a gate never seen red proves nothing).
set -uo pipefail
HERE="$(cd "$(dirname "$0")/.." && pwd)"

JSON="$HERE/docs/admin-console/exposure-budget.json"
MD="$HERE/docs/admin-console/exposure-budget.md"
GEN="$HERE/scripts/generate-exposure-budget.mjs"
POLICY="$HERE/docs/admin-console/exposure-policy.json"
ROOT="$HERE"
while [ $# -gt 0 ]; do
  case "$1" in
    --budget-json) JSON="$2"; shift 2 ;;
    --budget-md) MD="$2"; shift 2 ;;
    --generator) GEN="$2"; shift 2 ;;
    --policy) POLICY="$2"; shift 2 ;;
    --root) ROOT="$2"; shift 2 ;;
    *) echo "CANNOT VERIFY: unknown argument $1"; exit 2 ;;
  esac
done

command -v node >/dev/null 2>&1 || { echo "CANNOT VERIFY: node is not available, so the budget cannot be regenerated"; exit 2; }
[ -f "$JSON" ] || { echo "CANNOT VERIFY: committed budget missing: $JSON"; exit 2; }
[ -f "$MD" ] || { echo "CANNOT VERIFY: committed budget (markdown) missing: $MD"; exit 2; }
[ -f "$GEN" ] || { echo "CANNOT VERIFY: generator missing: $GEN"; exit 2; }
[ -f "$POLICY" ] || { echo "CANNOT VERIFY: policy missing: $POLICY"; exit 2; }

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
# Node on Windows resolves the path it is handed; a raw POSIX mktemp path would point at a
# directory that does not exist there (same trap the Atlas gate documents).
NTMP="$TMP"; NROOT="$ROOT"; NPOLICY="$POLICY"; NJSON="$JSON"
if command -v cygpath >/dev/null 2>&1; then
  NTMP="$(cygpath -m "$TMP")"; NROOT="$(cygpath -m "$ROOT")"; NPOLICY="$(cygpath -m "$POLICY")"; NJSON="$(cygpath -m "$JSON")"
fi

# -- 0. the generator imports nothing but node builtins ----------------------------------------
# Checked BEFORE running it: rows could hide in a sibling module, and a generator that pulls one
# in must be refused as such rather than reported as a regeneration failure.
imports="$(grep -nE '^[[:space:]]*import[[:space:]]' "$GEN" || true)"
bad_imports="$(printf '%s\n' "$imports" | grep -vE "from[[:space:]]+['\"]node:" | grep -v '^$' || true)"
if [ -n "$bad_imports" ]; then
  echo "EXPOSURE GATE RED: the generator imports something that is not a node builtin (rows could hide there):"
  echo "$bad_imports" | sed 's/^/  /'
  exit 1
fi

# -- 1. regenerate from the tree ---------------------------------------------------------------
node "$GEN" --root "$NROOT" --policy "$NPOLICY" --out-json "$NTMP/regenerated.json" --out-md "$NTMP/regenerated.md" > "$TMP/gen.log" 2>&1
rc=$?
if [ "$rc" -eq 2 ]; then
  echo "CANNOT VERIFY: the generator refused (exit 2):"
  sed 's/^/  /' "$TMP/gen.log"
  exit 2
fi
if [ "$rc" -ne 0 ]; then
  echo "EXPOSURE GATE RED: the generator failed (exit $rc). The schema and the policy disagree, or a"
  echo "  migration uses DDL the generator does not model. A new column needs a classification"
  echo "  decision in docs/admin-console/exposure-policy.json before the budget can regenerate:"
  sed 's/^/  /' "$TMP/gen.log"
  exit 1
fi
[ -s "$TMP/regenerated.json" ] || { echo "CANNOT VERIFY: the generator exited 0 but wrote no budget"; exit 2; }

# -- 2. byte-compare both committed files ------------------------------------------------------
for pair in "$JSON:$TMP/regenerated.json" "$MD:$TMP/regenerated.md"; do
  committed="${pair%%:*}"; fresh="${pair#*:}"
  # Compare with CRLF normalized away on the COMMITTED side only: .gitattributes pins both
  # files to LF, and the generator always writes LF, so a CRLF checkout is the one difference
  # that is not drift.
  if ! cmp -s <(tr -d '\r' < "$committed") "$fresh"; then
    echo "EXPOSURE GATE RED: DRIFT - regenerating from the tree does not reproduce the committed budget."
    echo "  committed: $committed"
    echo "  first differences:"
    diff <(tr -d '\r' < "$committed") "$fresh" 2>/dev/null | head -12 | sed 's/^/    /'
    echo "  Fix: run 'node scripts/generate-exposure-budget.mjs' and commit the result together with"
    echo "  the migration or policy change that moved it. Never edit the budget by hand."
    exit 1
  fi
done

# -- 3. the generator holds no hand-written rows -----------------------------------------------

# 3. Canaries come FROM the committed budget: every table name and every column name. Any of
#     them appearing in the generator as a quoted literal ("x", 'x', backtick x) or as an object
#     key (x:) is a hand-written row. The patterns are extended regular expressions built from
#     identifiers, which carry no metacharacters.
node -e '
const fs = require("fs");
const b = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
const c = new Set();
for (const t of b.tables) { c.add(t.name); for (const col of t.columns) c.add(col.name); }
for (const q of c) {
  console.log("[\"'"'"'`]" + q + "[\"'"'"'`]");
  console.log("(^|[^A-Za-z0-9_.])" + q + "[[:space:]]*:");
}
' "$NJSON" > "$TMP/canaries.txt" || { echo "CANNOT VERIFY: canary extraction from the budget failed"; exit 2; }
[ -s "$TMP/canaries.txt" ] || { echo "CANNOT VERIFY: zero canaries extracted, so the source scan grades nothing"; exit 2; }

hits="$(grep -nE -f "$TMP/canaries.txt" "$GEN" || true)"
if [ -n "$hits" ]; then
  echo "EXPOSURE GATE RED: the generator contains hand-written row literals (zero are allowed):"
  echo "$hits" | head -10 | sed 's/^/  /'
  exit 1
fi

canaries=$(( $(wc -l < "$TMP/canaries.txt") / 2 ))
tables=$(node -e 'const b=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")); console.log(b.tables.length + " tables, " + b.totals.columns + " columns")' "$NJSON")
echo "OK: exposure budget matches its sources byte for byte ($tables), and the generator carries none of the $canaries schema names as a literal or a key."
exit 0
