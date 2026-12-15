#!/usr/bin/env bash
# Covex Atlas drift gate. The covenant Atlas (docs/covenant-lab/covenant-atlas.json) is a
# GENERATED registry: every row is extracted from repo sources by
# scripts/generate-covenant-atlas.mjs. This gate holds two promises:
#
#   1. NO DRIFT. Regenerating from the current tree must reproduce the committed Atlas
#      byte for byte. A hand edit, a stale Atlas after a source change, or a generator
#      change without a regeneration all land here as exit 1.
#   2. NO HAND-WRITTEN ROWS. The generator itself must not contain any opcode name,
#      covenant kind id, parameter type, or builder variant name as a quoted literal.
#      The canary list is extracted from the committed Atlas itself, so the scan grows
#      with the registry and this script never has to name a canary verbatim.
#
# Exit codes: 0 pass; 1 drift or a planted row; 2 cannot verify (missing Atlas, missing
# node, or the generator itself refused with CANNOT VERIFY). Exit 2 is never a pass.
#
#   scripts/check-covenant-atlas-drift.sh [--atlas FILE] [--generator FILE] [--root DIR]
#
# The overrides exist for the selftest, which feeds this gate mutated copies and demands
# red (AGENTS.md rule 6: a gate never seen red proves nothing).
set -uo pipefail
HERE="$(cd "$(dirname "$0")/.." && pwd)"

ATLAS="$HERE/docs/covenant-lab/covenant-atlas.json"
GEN="$HERE/scripts/generate-covenant-atlas.mjs"
ROOT="$HERE"
while [ $# -gt 0 ]; do
  case "$1" in
    --atlas) ATLAS="$2"; shift 2 ;;
    --generator) GEN="$2"; shift 2 ;;
    --root) ROOT="$2"; shift 2 ;;
    *) echo "CANNOT VERIFY: unknown argument $1"; exit 2 ;;
  esac
done

command -v node >/dev/null 2>&1 || { echo "CANNOT VERIFY: node is not available, so the Atlas cannot be regenerated"; exit 2; }
[ -f "$ATLAS" ] || { echo "CANNOT VERIFY: committed Atlas missing: $ATLAS"; exit 2; }
[ -f "$GEN" ] || { echo "CANNOT VERIFY: generator missing: $GEN"; exit 2; }

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
# Node on Windows resolves the path it is handed; a raw POSIX mktemp path would point at a
# directory that does not exist there (same trap the matrix selftest documents).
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
  echo "ATLAS GATE RED: the generator failed (exit $rc):"
  sed 's/^/  /' "$TMP/gen.log"
  exit 1
fi

# -- 2. byte-compare against the committed Atlas -----------------------------------------------
if ! cmp -s "$ATLAS" "$OUTFILE"; then
  echo "ATLAS GATE RED: DRIFT - regenerating from the tree does not reproduce the committed Atlas."
  echo "  committed: $ATLAS"
  echo "  first differences:"
  diff "$ATLAS" "$OUTFILE" 2>/dev/null | head -12 | sed 's/^/    /'
  echo "  Fix: run 'node scripts/generate-covenant-atlas.mjs' and commit the result with the"
  echo "  source change that moved it. Never edit the Atlas by hand."
  exit 1
fi

# -- 3. the generator holds no hand-written rows -----------------------------------------------
# Canaries come FROM the committed Atlas: every opcode name (canonical and overlay), every
# roster kind id, every observed parameter type, every builder variant name. Any of them
# appearing as a quoted literal in the generator is a hand-written row.
node -e '
const fs = require("fs");
const a = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
const c = new Set();
for (const r of a.opcodes.table) { c.add(r.name); if (r.covenant_era_overlay) c.add(r.covenant_era_overlay.name); }
for (const k of a.kind_roster.kinds) c.add(k.id);
for (const v of a.builder_variants.variants) c.add(v.variant);
for (const t of a.compiler_abi.decoded_param_types_observed) c.add(t);
for (const t of a.compiler_abi.abi_arg_types_observed) c.add(t);
for (const q of c) {
  console.log("\"" + q + "\"");
  console.log("'" + q + "'");
  console.log("`" + q + "`");
}
' "$ATLAS" > "$TMP/canaries.txt" || { echo "CANNOT VERIFY: canary extraction from the Atlas failed"; exit 2; }
[ -s "$TMP/canaries.txt" ] || { echo "CANNOT VERIFY: zero canaries extracted, so the source scan grades nothing"; exit 2; }

hits="$(grep -nF -f "$TMP/canaries.txt" "$GEN" || true)"
if [ -n "$hits" ]; then
  echo "ATLAS GATE RED: the generator contains hand-written row literals (zero are allowed):"
  echo "$hits" | head -10 | sed 's/^/  /'
  exit 1
fi

canaries=$(grep -c '^"' "$TMP/canaries.txt")
echo "OK: Atlas matches its sources byte for byte, and the generator carries none of the $canaries registry names as a literal."
exit 0
