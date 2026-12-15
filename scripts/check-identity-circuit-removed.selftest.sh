#!/usr/bin/env bash
# Verify the verifier (rule 6): plant each shape the circuit came in, demand red.
#
# The gate this proves is a whole-tree grep, which is exactly the kind of check that rots into
# decoration: a pathspec typo, a lost -I flag or an over-eager exclude and it inspects a set that
# cannot contain a violation, then reports OK forever. Each case below plants ONE real shape the
# circuit actually had in this repo before removal, in a throwaway clone, and fails if the gate
# does not go red for it.
set -u

GATE="$(cd "$(dirname "$0")" && pwd)/check-identity-circuit-removed.sh"
[ -f "$GATE" ] || { echo "CANNOT VERIFY: gate not found at $GATE"; exit 2; }

TMP=$(mktemp -d) || exit 2
trap 'rm -rf "$TMP"' EXIT

FAIL=0
A='age'   # fragment assembly, so this selftest passes the gate's own scan too

plant() { # plant <case-name> <relative-path> <content>
  local name="$1" path="$2" body="$3"
  rm -rf "$TMP/repo"; mkdir -p "$TMP/repo"
  ( cd "$TMP/repo" && git init -q . && git config user.email t@t && git config user.name t )
  mkdir -p "$TMP/repo/$(dirname "$path")"
  printf '%s\n' "$body" > "$TMP/repo/$path"
  mkdir -p "$TMP/repo/scripts"
  cp "$GATE" "$TMP/repo/scripts/check-identity-circuit-removed.sh"
  ( cd "$TMP/repo" && git add -A >/dev/null 2>&1 )
  local out rc
  out=$( cd "$TMP/repo" && bash scripts/check-identity-circuit-removed.sh 2>&1 ); rc=$?
  if [ "$rc" -eq 1 ]; then
    echo "ok   [$name]: red, and for the right reason (exit 1)"
  else
    echo "FAIL [$name]: expected exit 1, got $rc"
    printf '%s\n' "$out" | head -5
    FAIL=1
  fi
}

plant "circom source is back"        "zk/${A}_verification.circom"          "template AgeCheck() {}"
plant "served artifact path is back" "frontend/public/zk/manifest.json"     "{\"id\": \"${A}_verification\"}"
plant "backend compiler arm is back" "backend/src/compiler.rs"              "\"${A}_verification\" => emit_it(unit),"
plant "config enum value is back"    "shared/covenant-config/schema.json"   "[\"${A}_verification\"]"
plant "short alias is back"          "frontend/src/x.jsx"                   "const k = '${A}_verify_v1';"
plant "camelCase prover is back"     "frontend/src/lib/zk/provers.js"       "async function proveAgeVerification() {}"
plant "prose mention is back"        "README.md"                            "The ${A}_verification circuit proves a threshold."

# The two shapes that ACTUALLY reached production and this gate missed. A second age-gating
# template shipped under a different id and a prose description, and the old pattern knew
# neither. These cases exist so the gate can never again be narrower than the feature.
plant "second gating id is back"     "backend/src/main.rs"                  "(\"${A}-gate\", \"Threshold Gate\", \"Unlock only for users who prove ${A} over a threshold (ZK).\")"
plant "alias id is back"             "frontend/src/lib/zk/resolveCircuit.js" "'gate-${A}-gate': 'something',"
plant "prose description is back"    "shared/templates-catalog.json"        "{\"description\": \"Unlock only for users who prove ${A} over a threshold (ZK).\"}"
plant "product label is back"        "frontend/src/x.jsx"                   "<h3>Age-Over-Threshold</h3>"

# And the honest inverse: a clean tree must pass, or every case above is meaningless.
rm -rf "$TMP/repo"; mkdir -p "$TMP/repo"
( cd "$TMP/repo" && git init -q . && git config user.email t@t && git config user.name t )
printf 'nothing to see here\n' > "$TMP/repo/README.md"
mkdir -p "$TMP/repo/scripts"
cp "$GATE" "$TMP/repo/scripts/check-identity-circuit-removed.sh"
( cd "$TMP/repo" && git add -A >/dev/null 2>&1 )
out=$( cd "$TMP/repo" && bash scripts/check-identity-circuit-removed.sh 2>&1 ); rc=$?
if [ "$rc" -eq 0 ]; then
  echo "ok   [clean tree]: green (exit 0), so the gate is not simply always-red"
else
  echo "FAIL [clean tree]: expected exit 0, got $rc"; printf '%s\n' "$out" | head -5; FAIL=1
fi

[ "$FAIL" -eq 0 ] && echo "AGE-VERIFICATION GATE SELFTEST: all cases behaved" || echo "AGE-VERIFICATION GATE SELFTEST: FAILED"
exit "$FAIL"
