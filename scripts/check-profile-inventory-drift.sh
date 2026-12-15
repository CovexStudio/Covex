#!/usr/bin/env bash
# Covex profile field-inventory drift gate. The inventory (docs/profile/field-inventory.json)
# is a GENERATED classification: every column of the live schema, every writer of it, and the
# provenance of every written value, extracted from repo sources by
# scripts/generate-profile-field-inventory.mjs. This gate holds two promises:
#
#   1. NO DRIFT. Regenerating from the current tree must reproduce the committed inventory
#      byte for byte. A hand edit, a stale inventory after a schema or writer change, or a
#      generator change without a regeneration all land here as exit 1. That is what makes
#      the inventory honest: a new column, a new INSERT, or a new route that writes a string
#      cannot appear in the tree without its provenance row appearing beside it.
#   2. NO HAND-WRITTEN ROWS. The generator must not name any table, column or resolver field,
#      quoted OR bare, in code OR in a comment, and must not carry the machinery a disguised
#      row needs: character decoders, hashes, environment reads, hex-keyed tables, or
#      positional indexing into the table list. The canary list is extracted from the
#      committed inventory itself, so the scan grows with the schema and this script never
#      has to name a canary verbatim. The generator therefore may not use a field name even
#      as an identifier or in prose; rename, never weaken the scan.
#
#      Known limit, stated so nobody mistakes the scan for a boundary: a row selected by
#      arithmetic position, or a name assembled from split literals, passes this scan. Those
#      shapes are caught by reading the diff (the phase-1 hostile critic reads this file),
#      not by grep. The scan raises the cost of a hand-written row and catches every natural
#      way of writing one; it does not replace review.
#
# Exit codes: 0 pass; 1 drift or a planted row; 2 cannot verify (missing inventory, missing
# node, or the generator itself refused with CANNOT VERIFY). Exit 2 is never a pass.
#
#   scripts/check-profile-inventory-drift.sh [--inventory FILE] [--generator FILE] [--root DIR]
#
# The overrides exist for the selftest, which feeds this gate mutated copies and demands red
# (AGENTS.md rule 6: a gate never seen red proves nothing).
set -uo pipefail
HERE="$(cd "$(dirname "$0")/.." && pwd)"

INVENTORY="$HERE/docs/profile/field-inventory.json"
GEN="$HERE/scripts/generate-profile-field-inventory.mjs"
ROOT="$HERE"
while [ $# -gt 0 ]; do
  case "$1" in
    --inventory) INVENTORY="$2"; shift 2 ;;
    --generator) GEN="$2"; shift 2 ;;
    --root) ROOT="$2"; shift 2 ;;
    *) echo "CANNOT VERIFY: unknown argument $1"; exit 2 ;;
  esac
done

command -v node >/dev/null 2>&1 || { echo "CANNOT VERIFY: node is not available, so the inventory cannot be regenerated"; exit 2; }
[ -f "$INVENTORY" ] || { echo "CANNOT VERIFY: committed inventory missing: $INVENTORY"; exit 2; }
[ -f "$GEN" ] || { echo "CANNOT VERIFY: generator missing: $GEN"; exit 2; }

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
# Node on Windows resolves the path it is handed; a raw POSIX mktemp path would point at a
# directory that does not exist there (same trap the Atlas gate documents).
OUTFILE="$TMP/regenerated.json"
command -v cygpath >/dev/null 2>&1 && OUTFILE="$(cygpath -m "$OUTFILE")"

# -- 1. regenerate from the tree ---------------------------------------------------------------
node "$GEN" --root "$ROOT" --out "$OUTFILE" > "$TMP/gen.log" 2>&1
rc=$?
if [ "$rc" -eq 2 ]; then
  echo "CANNOT VERIFY: the generator refused (exit 2):"
  sed 's/^/  /' "$TMP/gen.log"
  exit 2
fi
if [ "$rc" -ne 0 ]; then
  echo "PROFILE INVENTORY GATE RED: the generator failed (exit $rc):"
  sed 's/^/  /' "$TMP/gen.log"
  exit 1
fi

# -- 2. byte-compare against the committed inventory -------------------------------------------
if ! cmp -s "$INVENTORY" "$OUTFILE"; then
  echo "PROFILE INVENTORY GATE RED: DRIFT - regenerating from the tree does not reproduce the committed inventory."
  echo "  committed: $INVENTORY"
  echo "  first differences:"
  diff "$INVENTORY" "$OUTFILE" 2>/dev/null | head -12 | sed 's/^/    /'
  echo "  Fix: run 'node scripts/generate-profile-field-inventory.mjs' and commit the result with the"
  echo "  source change that moved it. Never edit the inventory by hand."
  exit 1
fi

# -- 3. the generator holds no hand-written rows -----------------------------------------------
# Canaries come FROM the committed inventory: every table name, every column name, every
# resolver-field name. Any of them appearing in the generator - quoted, or bare as a word in
# code or prose - is a hand-written row (or the prose that documents one).
node -e '
const fs = require("fs");
const inv = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
const c = new Set();
for (const t of inv.tables) { c.add(t.table); for (const col of t.columns) c.add(col.column); }
for (const f of inv.resolver_fields) c.add(f.field);
for (const q of c) console.log(q);
' "$INVENTORY" > "$TMP/canaries.txt" || { echo "CANNOT VERIFY: canary extraction from the inventory failed"; exit 2; }
[ -s "$TMP/canaries.txt" ] || { echo "CANNOT VERIFY: zero canaries extracted, so the source scan grades nothing"; exit 2; }

# 3a. bare word-boundary scan (covers the quoted forms too: a quote is a word boundary).
hits="$(node -e '
const fs = require("fs");
const names = fs.readFileSync(process.argv[1], "utf8").split("\n").filter(Boolean);
const lines = fs.readFileSync(process.argv[2], "utf8").split("\n");
let out = [];
lines.forEach((line, i) => {
  for (const n of names) {
    if (new RegExp("(?<![A-Za-z0-9_])" + n + "(?![A-Za-z0-9_])").test(line)) out.push(`${i + 1}:${n}: ${line.trim().slice(0, 140)}`);
  }
});
console.log(out.join("\n"));
' "$TMP/canaries.txt" "$GEN")"
if [ -n "$hits" ]; then
  echo "PROFILE INVENTORY GATE RED: the generator contains hand-written row literals (zero are allowed; a field name may not appear even as a bare word):"
  echo "$hits" | head -10 | sed 's/^/  /'
  exit 1
fi

# 3b. the machinery of a disguised row: decoders, hashes, environment reads, hex-keyed tables,
#     positional indexing into the table or column lists.
disguise="$(grep -nE 'fromCharCode|fromCodePoint|charCodeAt|Buffer\.from|\batob\b|\bbtoa\b|TextDecoder|decodeURIComponent|createHash|node:crypto|process\.env|\\u[0-9a-fA-F]{4}|\\x[0-9a-fA-F]{2}|["'"'"'`][0-9a-f]{12,}["'"'"'`]|\btables\s*\[\s*[0-9]|\.columns\s*\[\s*[0-9]' "$GEN" || true)"
if [ -n "$disguise" ]; then
  echo "PROFILE INVENTORY GATE RED: the generator carries the machinery of a disguised hand-written row (a decoder, a hash, an environment read, a hex key, or positional table indexing):"
  echo "$disguise" | head -10 | sed 's/^/  /'
  exit 1
fi

canaries=$(grep -c . "$TMP/canaries.txt")
echo "OK: profile field inventory matches its sources byte for byte, and the generator carries none of the $canaries field names as a literal or a bare word, and none of the disguise machinery."
exit 0
