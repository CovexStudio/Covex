#!/usr/bin/env bash
# Covex Atlas frontend-copy gate. The /atlas page is RENDERED FROM the covenant Atlas, never
# transcribed from it, and this gate is what makes that sentence checkable.
#
# THE SOURCE OF TRUTH IS docs/covenant-lab/covenant-atlas.json (itself generated from eight
# backend and frontend sources, and byte-compared by scripts/check-covenant-atlas-drift.sh).
# frontend/scripts/generate-atlas-data.mjs carries those bytes into the frontend as two
# COMMITTED artifacts:
#
#   frontend/src/generated/covenant-atlas.json       the source, byte for byte
#   frontend/src/generated/covenant-atlas.core.json  the source minus opcodes.table
#
# HAND-EDITING EITHER COPY IS WHAT THIS GATE CATCHES, and so is leaving one stale after the
# Atlas moved. Three promises:
#
#   1. THE COPY IS THE SOURCE. frontend/src/generated/covenant-atlas.json is compared with
#      docs/covenant-lab/covenant-atlas.json directly, byte for byte. One character apart is
#      exit 1.
#   2. NO DRIFT IN EITHER ARTIFACT. Both files are regenerated from the source into a scratch
#      directory and byte-compared, so the split file is held to the same standard as the copy
#      and a generator change without a regeneration lands here.
#   3. NO TRANSCRIBED ROWS ON THE RENDERING SURFACES. Every opcode name, overlay name, covenant
#      kind id and builder variant name is extracted FROM the committed Atlas and must not
#      appear as a quoted literal in the page, its helper module, or the generator. A page that
#      names a kind has stopped being generated from the document, whatever it renders. The
#      canary list is built from the Atlas itself, so it grows with the registry and this script
#      never has to name a canary verbatim.
#
# Exit codes: 0 pass; 1 drift or a transcribed row; 2 cannot verify (missing node, missing
# source, missing artifact, missing surface, a generator that refused, or zero canaries
# extracted, which would make promise 3 grade nothing). Exit 2 is never a pass.
#
#   scripts/check-atlas-frontend-copy.sh [--source FILE] [--copy FILE] [--core FILE]
#                                        [--generator FILE] [--surface FILE ...] [--root DIR]
#
# The overrides exist for the selftest, which feeds this gate mutated copies and demands red
# (AGENTS.md rule 6: a gate never seen red proves nothing).
set -uo pipefail
HERE="$(cd "$(dirname "$0")/.." && pwd)"

ROOT="$HERE"
SOURCE="$HERE/docs/covenant-lab/covenant-atlas.json"
COPY="$HERE/frontend/src/generated/covenant-atlas.json"
CORE="$HERE/frontend/src/generated/covenant-atlas.core.json"
GEN="$HERE/frontend/scripts/generate-atlas-data.mjs"
SURFACES=()
SURFACES_SET=0
while [ $# -gt 0 ]; do
  case "$1" in
    --root) ROOT="$2"; shift 2 ;;
    --source) SOURCE="$2"; shift 2 ;;
    --copy) COPY="$2"; shift 2 ;;
    --core) CORE="$2"; shift 2 ;;
    --generator) GEN="$2"; shift 2 ;;
    --surface) SURFACES+=("$2"); SURFACES_SET=1; shift 2 ;;
    *) echo "CANNOT VERIFY: unknown argument $1"; exit 2 ;;
  esac
done
if [ "$SURFACES_SET" -eq 0 ]; then
  SURFACES=(
    "$HERE/frontend/src/pages/Atlas.jsx"
    "$HERE/frontend/src/lib/atlas.js"
    "$GEN"
  )
fi

command -v node >/dev/null 2>&1 || { echo "CANNOT VERIFY: node is not available, so nothing can be regenerated"; exit 2; }
[ -f "$SOURCE" ] || { echo "CANNOT VERIFY: the Atlas source is missing: $SOURCE"; exit 2; }
[ -f "$COPY" ]   || { echo "CANNOT VERIFY: the generated frontend copy is missing: $COPY"; exit 2; }
[ -f "$CORE" ]   || { echo "CANNOT VERIFY: the generated core projection is missing: $CORE"; exit 2; }
[ -f "$GEN" ]    || { echo "CANNOT VERIFY: the generator is missing: $GEN"; exit 2; }
for s in "${SURFACES[@]}"; do
  [ -f "$s" ] || { echo "CANNOT VERIFY: a rendering surface this gate must scan is missing: $s"; exit 2; }
done

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
# Node on Windows resolves the path it is handed; a raw POSIX mktemp path points at a directory
# that does not exist there (the same trap the Atlas drift gate documents).
NTMP="$TMP"
NROOT="$ROOT"
if command -v cygpath >/dev/null 2>&1; then
  NTMP="$(cygpath -m "$TMP")"
  NROOT="$(cygpath -m "$ROOT")"
fi

# -- 1. the copy IS the source, compared directly ------------------------------------------------
if ! cmp -s "$SOURCE" "$COPY"; then
  echo "ATLAS COPY GATE RED: DRIFT - the generated frontend copy is not the Atlas source."
  echo "  source: $SOURCE"
  echo "  copy:   $COPY"
  echo "  first differences:"
  diff "$SOURCE" "$COPY" 2>/dev/null | head -12 | sed 's/^/    /'
  echo "  Fix: regenerate with frontend/scripts/generate-atlas-data.mjs and commit the result."
  echo "  Never edit the copy by hand; this gate exists because two copies can disagree."
  exit 1
fi

# -- 2. both artifacts regenerate byte-identically ------------------------------------------------
node "$GEN" --root "$NROOT" --out-dir "$NTMP/generated" > "$TMP/gen.log" 2>&1
rc=$?
if [ "$rc" -eq 2 ]; then
  echo "CANNOT VERIFY: the generator refused (exit 2):"
  sed 's/^/  /' "$TMP/gen.log"
  exit 2
fi
if [ "$rc" -ne 0 ]; then
  echo "ATLAS COPY GATE RED: the generator failed (exit $rc):"
  sed 's/^/  /' "$TMP/gen.log"
  exit 1
fi
for pair in "covenant-atlas.json|$COPY" "covenant-atlas.core.json|$CORE"; do
  name="${pair%%|*}"
  committed="${pair#*|}"
  fresh="$TMP/generated/$name"
  if [ ! -f "$fresh" ]; then
    echo "CANNOT VERIFY: the generator did not emit $name, so nothing was compared"
    exit 2
  fi
  if ! cmp -s "$committed" "$fresh"; then
    echo "ATLAS COPY GATE RED: DRIFT - regenerating from the source does not reproduce $name."
    echo "  committed: $committed"
    echo "  first differences:"
    diff "$committed" "$fresh" 2>/dev/null | head -12 | sed 's/^/    /'
    echo "  Fix: regenerate with frontend/scripts/generate-atlas-data.mjs and commit the result"
    echo "  with the change that moved the Atlas. Never edit a generated copy by hand."
    exit 1
  fi
done

# -- 3. no transcribed rows on the rendering surfaces ---------------------------------------------
# Canaries come FROM the committed Atlas: every opcode name (canonical and covenant-era overlay),
# every roster kind id, every roster variant, every builder variant name. Any of them appearing
# as a quoted literal on a surface that RENDERS the Atlas means that surface stopped reading the
# document and started repeating it. Quote characters are built by char code so this script never
# has to carry a nested quote of its own.
node "$HERE/scripts/atlas-copy-canaries.mjs" "$SOURCE" > "$TMP/canaries.txt"
if [ $? -ne 0 ] || [ ! -s "$TMP/canaries.txt" ]; then
  echo "CANNOT VERIFY: zero canaries extracted from the Atlas, so the surface scan grades nothing"
  exit 2
fi

: > "$TMP/hits.txt"
for s in "${SURFACES[@]}"; do
  base="${s##*/}"
  grep -nF -f "$TMP/canaries.txt" "$s" | sed "s|^|$base:|" >> "$TMP/hits.txt"
done
if [ -s "$TMP/hits.txt" ]; then
  echo "ATLAS COPY GATE RED: a rendering surface carries transcribed registry names (zero are allowed):"
  head -10 "$TMP/hits.txt" | sed 's/^/  /'
  echo "  Fix: render the name from the Atlas document instead of typing it."
  exit 1
fi

canaries=$(grep -c '^"' "$TMP/canaries.txt")
echo "OK: the frontend copy is the Atlas source byte for byte, the core projection regenerates"
echo "    byte-identically, and none of the $canaries registry names is typed on the ${#SURFACES[@]} rendering surfaces."
exit 0
