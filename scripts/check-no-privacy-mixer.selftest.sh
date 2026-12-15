#!/usr/bin/env bash
# Selftest for scripts/check-no-privacy-mixer.sh. Runs FIRST, immediately before the gate it
# proves, matching the convention used elsewhere here.
#
# WHY THIS EXISTS. The gate had no selftest and was blind to the likeliest shape of the thing it
# guards against.
#
# Check 1 used `pcregrep -M` to span lines, falling back to a single-line grep when pcregrep was
# absent. pcregrep IS absent on this estate, and Debian and Ubuntu no longer ship it, so the
# fallback was in practice the only path that ever ran. rustfmt is mandatory in this repo and it
# formats a long insert across lines, so the fallback could not see the exact shape a resurrection
# would take. Measured 2026-09-11: the rustfmt form returned "OK: no privacy_mixer_v1 signing
# dispatch" and exit 0, while the identical code on one line correctly exited 1.
#
# Separately, a checkout with no backend/src printed a note and fell through to the same OK line,
# asserting the backend dispatch was clean without having read a backend at all.
#
# This gate exists for a legal and sanctions posture: the co-sign path and every served artifact
# were removed deliberately, and main.rs disavows a first-party mixer. A false green here says a
# disavowed capability is absent when nobody looked.
set -uo pipefail

GATE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/check-no-privacy-mixer.sh"
[ -f "$GATE" ] || { echo "CANNOT VERIFY: gate not found beside this selftest: $GATE"; exit 2; }

# Assembled so this file never carries the gated identifier verbatim.
ID="privacy_mixer""_v1"

pass=0
fail=0
note() {
  if [ "$2" = "$3" ]; then
    pass=$((pass + 1)); printf 'ok   [%s]: exit %s as demanded\n' "$1" "$3"
  else
    fail=$((fail + 1)); printf 'SELFTEST FAIL: [%s]: expected exit %s, got %s\n' "$1" "$2" "$3"
    head -4 "$TMP/out" 2>/dev/null | sed 's/^/        /'
  fi
}

TMP=$(mktemp -d) || { echo "CANNOT VERIFY: no temp dir"; exit 2; }
cleanup() { rm -rf "$TMP"; }
trap cleanup EXIT

setup() {
  rm -rf "$TMP/repo"
  mkdir -p "$TMP/repo/scripts" "$TMP/repo/backend/src"
  cp "$GATE" "$TMP/repo/scripts/"
  printf 'fn main() {}\n' > "$TMP/repo/backend/src/main.rs"
  ( cd "$TMP/repo" && git init -q . && git config user.name "CovexStudio selftest" \
    && git config user.email "selftest@example.invalid" && git add -A && git commit -q -m seed ) 2>/dev/null
}

run_gate() { ( cd "$TMP/repo" && bash scripts/"$(basename "$GATE")" >"$TMP/out" 2>&1; echo $? ); }

# --- control ------------------------------------------------------------------------------------
setup
rc=$(run_gate); note "clean backend/src" 0 "$rc"

# --- THE REGRESSION: the rustfmt shape, split across lines ---------------------------------------
setup
{
  printf 'fn build() {\n    let mut m = Registry::new();\n    m.insert(\n'
  printf '        "%s",\n' "$ID"
  printf '        Box::new(crate::mixer::PrivacyMixerVerifier::new(vkey_bytes())),\n    );\n}\n'
} > "$TMP/repo/backend/src/registry.rs"
rc=$(run_gate); note "registry insert split across lines (rustfmt shape)" 1 "$rc"
grep -q 'registered in the verifier registry' "$TMP/out" || { fail=$((fail + 1)); echo "SELFTEST FAIL: red, but not for the registration reason"; }

# --- the same thing on one line must still be caught ---------------------------------------------
setup
printf 'fn build() { m.insert("%s", Box::new(V::new())); }\n' "$ID" > "$TMP/repo/backend/src/registry.rs"
rc=$(run_gate); note "registry insert on one line" 1 "$rc"

# --- a dispatch branch split across lines ---------------------------------------------------------
setup
{
  printf 'fn dispatch(req: &Req) {\n    if req.circuit_type\n'
  printf '        == "%s"\n' "$ID"
  printf '    { sign(req); }\n}\n'
} > "$TMP/repo/backend/src/h.rs"
rc=$(run_gate); note "circuit_type branch split across lines" 1 "$rc"

# --- a match arm naming the mixer -----------------------------------------------------------------
setup
printf 'fn allow(k: &str) -> bool { matches!(k, "%s" | "other") }\n' "$ID" > "$TMP/repo/backend/src/a.rs"
rc=$(run_gate); note "allowlist arm naming the mixer" 1 "$rc"

# --- a removed helper coming back -------------------------------------------------------------------
setup
printf 'fn x() { mixer_record_nullifier(&n); }\n' > "$TMP/repo/backend/src/n.rs"
rc=$(run_gate); note "removed nullifier helper is back" 1 "$rc"

# --- prose must NOT trip it: this repo discusses the removal by name --------------------------------
setup
printf '// the %s dispatch was removed in August and must not return\nfn main() {}\n' "$ID" > "$TMP/repo/backend/src/main.rs"
rc=$(run_gate); note "comment mentioning the identifier" 0 "$rc"

# --- a checkout with no backend at all must refuse, not claim clean ----------------------------------
setup
rm -rf "$TMP/repo/backend"
rc=$(run_gate); note "no backend/src tree" 2 "$rc"
grep -q 'CANNOT VERIFY' "$TMP/out" || { fail=$((fail + 1)); echo "SELFTEST FAIL: exited 2 without saying CANNOT VERIFY"; }

# --- a backend/src with no .rs files must refuse too --------------------------------------------------
setup
rm -f "$TMP/repo/backend/src"/*.rs
rc=$(run_gate); note "backend/src with no .rs files" 2 "$rc"

echo ""
echo "passed=$pass failed=$fail"
if [ "$fail" -ne 0 ]; then
  echo "check-no-privacy-mixer selftest FAIL"
  exit 1
fi
echo "check-no-privacy-mixer selftest PASS: the dispatch shapes go red split across lines as well as on one, prose stays green, and a missing backend refuses."
exit 0
